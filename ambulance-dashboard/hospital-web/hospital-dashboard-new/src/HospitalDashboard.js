import { useEffect, useMemo, useRef, useState } from "react";
import { collection, deleteDoc, doc, onSnapshot, serverTimestamp, setDoc } from "firebase/firestore";
import TrackingMap from "./TrackingMap";
import { db } from "./firebase";

const DEFAULT_CENTER = [12.9716, 77.5946];
const CANONICAL_ACCIDENT_STATUSES = new Set(["WAITING", "DISPATCHED", "ARRIVING", "PICKED_UP", "COMPLETED", "CANCELLED"]);
const CANONICAL_HOSPITAL_STATUSES = new Set(["PENDING", "PREPARED", "ADMITTED", "DISCHARGED"]);
const ACCIDENT_CLOSED_STATES = new Set(["COMPLETED", "CANCELLED", "RESOLVED", "CLOSED"]);
const warnedLegacyStatusIds = new Set();
const warnedLegacyAmbulanceIds = new Set();

const normalizeStatus = (value) => (typeof value === "string" ? value.trim().toUpperCase() : "");

const readField = (obj, keys, fallback = "") => {
  for (const key of keys) {
    if (obj && obj[key] != null && obj[key] !== "") return obj[key];
  }
  return fallback;
};

const toDateMs = (value) => {
  if (!value) return 0;
  if (typeof value === "number") return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value?.toMillis === "function") return value.toMillis();
  if (typeof value?.seconds === "number") return value.seconds * 1000;
  return 0;
};

const asLatLng = (source) => {
  if (!source) return null;
  if (Array.isArray(source) && source.length >= 2) {
    const lat = Number(source[0]);
    const lng = Number(source[1]);
    return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
  }
  if (typeof source === "string" && source.includes(",")) {
    const [latStr, lngStr] = source.split(",");
    const lat = Number(latStr.trim());
    const lng = Number(lngStr.trim());
    return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
  }

  const lat = Number(
    readField(
      source,
      ["lat", "latitude", "_lat", "locationLat", "accidentLat", "currentLat", "currentLatitude", "gpsLat", "liveLat"],
      Number.NaN
    )
  );
  const lng = Number(
    readField(
      source,
      ["lng", "lon", "long", "longitude", "_long", "locationLng", "accidentLng", "currentLng", "currentLongitude", "gpsLng", "liveLng"],
      Number.NaN
    )
  );

  return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
};

const getAccidentLocation = (alert) =>
  asLatLng(alert?.accidentLocation) ||
  asLatLng(alert?.location) ||
  asLatLng(alert?.coordinates) ||
  asLatLng(alert?.geoPoint) ||
  asLatLng(alert);

const getHospitalLocation = (...sources) => {
  for (const source of sources) {
    if (!source) continue;

    const explicit = asLatLng({
      lat: readField(source, ["hospitalLat", "hospitalLatitude", "lat", "latitude"], Number.NaN),
      lng: readField(source, ["hospitalLng", "hospitalLon", "hospitalLong", "hospitalLongitude", "lng", "longitude"], Number.NaN)
    });
    if (explicit) return explicit;

    const nested = asLatLng(source?.hospitalLocation) || asLatLng(source?.hospitalCoordinates) || asLatLng(source?.location);
    if (nested) return nested;

    const direct = asLatLng(source);
    if (direct) return direct;
  }

  return null;
};

const getAccidentStatus = (alert) => {
  const canonical = normalizeStatus(alert?.status);
  if (canonical) return canonical;
  const legacy = normalizeStatus(alert?.accidentStatus);
  return legacy || "WAITING";
};

const getAssignedAmbulanceId = (alert) =>
  String(
    readField(alert, ["ambulanceId", "assignedAmbulanceId", "assignedAmbulance", "assignedAmbulanceNo"], "")
  ).trim();

const getHospitalStatus = (alert) => {
  const status = normalizeStatus(alert?.hospitalStatus);
  return status || "PENDING";
};

const getAmbulanceLocation = (ambulance) =>
  asLatLng(ambulance?.currentLocation) ||
  asLatLng(ambulance?.liveLocation) ||
  asLatLng(ambulance?.lastKnownLocation) ||
  asLatLng(ambulance?.gpsLocation) ||
  asLatLng(ambulance?.gps) ||
  asLatLng(ambulance?.latestLocation) ||
  asLatLng(ambulance?.location) ||
  asLatLng(ambulance?.coordinates) ||
  asLatLng(ambulance?.position) ||
  asLatLng(ambulance?.currentCoordinates) ||
  asLatLng(ambulance);

const getAmbulanceLabel = (ambulance) =>
  String(
    readField(ambulance, ["ambulanceId", "vehicleNo", "vehicleNumber", "registrationNumber", "name", "id"], "Ambulance")
  );

const getAmbulanceLookupKeys = (ambulance) =>
  [
    ambulance?.id,
    ambulance?.ambulanceId,
    ambulance?.vehicleNo,
    ambulance?.vehicleNumber,
    ambulance?.registrationNumber,
    ambulance?.name
  ]
    .map((value) => String(value || "").trim())
    .filter(Boolean);

const haversineKm = (a, b) => {
  if (!a || !b) return null;
  const [lat1, lon1] = a;
  const [lat2, lon2] = b;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const q =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(q), Math.sqrt(1 - q));
  return earthRadiusKm * c;
};

const formatDistance = (distanceKm) => {
  if (distanceKm == null) return "N/A";
  if (distanceKm < 1) return `${Math.round(distanceKm * 1000)} m`;
  return `${distanceKm.toFixed(1)} km`;
};

const estimateEtaMinutes = (distanceKm, speedKmph) => {
  if (distanceKm == null) return "N/A";
  const speed = Number.isFinite(speedKmph) && speedKmph > 0 ? speedKmph : 45;
  return `${Math.max(1, Math.round((distanceKm / speed) * 60))} min`;
};

const parseSpecialties = (value) => {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim().toUpperCase()).filter(Boolean);
  }
  if (typeof value === "string") {
    return value
      .split(/[,\n]/g)
      .map((item) => item.trim().toUpperCase())
      .filter(Boolean);
  }
  return [];
};

const normalizeBloodInventory = (value) => {
  if (!value || typeof value !== "object") return {};
  const next = {};
  Object.entries(value).forEach(([group, units]) => {
    const normalizedGroup = String(group || "").trim().toUpperCase();
    const normalizedUnits = Number(units);
    if (normalizedGroup) next[normalizedGroup] = Number.isFinite(normalizedUnits) ? normalizedUnits : 0;
  });
  return next;
};

const getRequiredSpecialty = (alert) =>
  String(
    readField(alert, ["requiredSpecialty", "requiredSpeciality", "specialty", "speciality", "traumaType"], "")
  )
    .trim()
    .toUpperCase();

const getChosenHospitalId = (alert) =>
  String(readField(alert, ["selectedHospitalId", "assignedHospitalId"], "")).trim();

const parseListInput = (value) =>
  value
    .split(/[\n,]/g)
    .map((item) => item.trim())
    .filter(Boolean);

const logLegacySchemaWarnings = (alert) => {
  if (!alert?.id) return;

  if (!alert.status && alert.accidentStatus && !warnedLegacyStatusIds.has(alert.id)) {
    warnedLegacyStatusIds.add(alert.id);
    console.warn(`[hospital-dashboard] Accident ${alert.id} uses legacy accidentStatus without canonical status.`);
  }

  if (!alert.ambulanceId && alert.assignedAmbulanceId && !warnedLegacyAmbulanceIds.has(alert.id)) {
    warnedLegacyAmbulanceIds.add(alert.id);
    console.warn(`[hospital-dashboard] Accident ${alert.id} uses legacy assignedAmbulanceId without canonical ambulanceId.`);
  }
};

const getAlertCoreFields = (alert) => {
  const latLng = getAccidentLocation(alert);
  const locationText = readField(
    alert,
    ["accidentAddress", "locationName", "address", "locationText", "placeName"],
    latLng ? `${latLng[0].toFixed(4)}, ${latLng[1].toFixed(4)}` : "Unknown"
  );

  return {
    patientName: String(readField(alert, ["patientName", "userName", "victimName", "name"], "Unknown")),
    bloodGroup: String(readField(alert, ["bloodGroup", "blood_group", "bloodType"], "UNKNOWN")).toUpperCase(),
    status: getAccidentStatus(alert),
    ambulanceId: getAssignedAmbulanceId(alert),
    hospitalStatus: getHospitalStatus(alert),
    latLng,
    locationText
  };
};

const caseKeyForAlert = (alert) => {
  const explicitId = readField(alert, ["caseId", "incidentId", "alertId", "requestId", "tripId"], "");
  if (explicitId) return `id:${String(explicitId)}`;

  const core = getAlertCoreFields(alert);
  const locKey = core.latLng ? `${core.latLng[0].toFixed(3)},${core.latLng[1].toFixed(3)}` : "no-location";
  return `fallback:${core.patientName.trim().toLowerCase()}|${locKey}|${core.status}`;
};

const dedupeAlertsByCase = (items) => {
  const seen = new Set();
  return items.filter((item) => {
    const key = caseKeyForAlert(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const buildCanonicalAccidentPatch = (alert, patch) => {
  const status = getAccidentStatus(alert);
  const ambulanceId = getAssignedAmbulanceId(alert);
  const hospitalStatus = getHospitalStatus({ ...alert, ...patch });

  return {
    status: CANONICAL_ACCIDENT_STATUSES.has(status) ? status : "WAITING",
    hospitalStatus: CANONICAL_HOSPITAL_STATUSES.has(hospitalStatus) ? hospitalStatus : "PENDING",
    ...(ambulanceId ? { ambulanceId } : {}),
    ...patch,
    updatedAt: serverTimestamp()
  };
};

export default function HospitalDashboard() {
  const [alerts, setAlerts] = useState([]);
  const [ambulances, setAmbulances] = useState([]);
  const [resources, setResources] = useState({});
  const [hospitalConfig, setHospitalConfig] = useState({});
  const [hospitalProfile, setHospitalProfile] = useState({});
  const [hospitals, setHospitals] = useState([]);
  const [trafficCommands, setTrafficCommands] = useState([]);
  const [systemLocks, setSystemLocks] = useState([]);
  const [adminForm, setAdminForm] = useState({
    hospitalName: "",
    hospitalLocation: "",
    doctorsList: "",
    ambulanceFleet: ""
  });
  const [selectedAlertId, setSelectedAlertId] = useState("");
  const [saveMessage, setSaveMessage] = useState("");
  const [deleteMessage, setDeleteMessage] = useState("");
  const [locateMessage, setLocateMessage] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [isUpdatingHospitalStatus, setIsUpdatingHospitalStatus] = useState(false);
  const [isAssigningHospital, setIsAssigningHospital] = useState(false);
  const [isSendingHospitalSignal, setIsSendingHospitalSignal] = useState(false);
  const [selectedHospitalId, setSelectedHospitalId] = useState("");
  const [routes, setRoutes] = useState({});
  const [mapFocusRequest, setMapFocusRequest] = useState(null);
  const hasHydratedAdminForm = useRef(false);
  const ambulanceDashboardUrl = process.env.REACT_APP_AMBULANCE_DASHBOARD_URL || "http://localhost:3000";

  useEffect(() => {
    const unsubAlerts = onSnapshot(collection(db, "accidents"), (snap) => {
      const nextAlerts = snap.docs.map((item) => ({ id: item.id, ...item.data() }));
      nextAlerts.forEach(logLegacySchemaWarnings);
      setAlerts(nextAlerts);
    });
    const unsubAmbulances = onSnapshot(collection(db, "ambulances"), (snap) => {
      setAmbulances(snap.docs.map((item) => ({ id: item.id, ...item.data() })));
    });
    const unsubResources = onSnapshot(doc(db, "hospitalResources", "main"), (snap) => {
      setResources(snap.exists() ? snap.data() : {});
    });
    const unsubHospitalProfile = onSnapshot(doc(db, "hospitals", "hospital1"), (snap) => {
      setHospitalProfile(snap.exists() ? snap.data() : {});
    });
    const unsubHospitals = onSnapshot(collection(db, "hospitals"), (snap) => {
      setHospitals(snap.docs.map((item) => ({ id: item.id, ...item.data() })));
    });
    const unsubTrafficCommands = onSnapshot(collection(db, "traffic_commands"), (snap) => {
      setTrafficCommands(snap.docs.map((item) => ({ id: item.id, ...item.data() })));
    });
    const unsubSystemLocks = onSnapshot(collection(db, "system_locks"), (snap) => {
      setSystemLocks(snap.docs.map((item) => ({ id: item.id, ...item.data() })));
    });
    const unsubAdmin = onSnapshot(doc(db, "hospitalConfig", "main"), (snap) => {
      if (!snap.exists()) return;
      const data = snap.data();
      setHospitalConfig(data);
      if (!hasHydratedAdminForm.current) {
        setAdminForm({
          hospitalName: String(data.hospitalName || ""),
          hospitalLocation: String(data.hospitalLocation || ""),
          doctorsList: Array.isArray(data.doctorsList) ? data.doctorsList.join(", ") : String(data.doctorsList || ""),
          ambulanceFleet: Array.isArray(data.ambulanceFleet) ? data.ambulanceFleet.join(", ") : String(data.ambulanceFleet || "")
        });
        hasHydratedAdminForm.current = true;
      }
    });

    return () => {
      unsubAlerts();
      unsubAmbulances();
      unsubResources();
      unsubHospitalProfile();
      unsubHospitals();
      unsubTrafficCommands();
      unsubSystemLocks();
      unsubAdmin();
    };
  }, []);

  const ambulanceLookupByRef = useMemo(() => {
    const lookup = new Map();
    ambulances.forEach((ambulance) => {
      getAmbulanceLookupKeys(ambulance).forEach((key) => lookup.set(key, ambulance));
    });
    return lookup;
  }, [ambulances]);

  const sortedAlerts = useMemo(
    () =>
      [...alerts].sort((left, right) => {
        const leftTime = toDateMs(readField(left, ["updatedAt", "timestamp", "createdAt", "reportedAt"], 0));
        const rightTime = toDateMs(readField(right, ["updatedAt", "timestamp", "createdAt", "reportedAt"], 0));
        return rightTime - leftTime;
      }),
    [alerts]
  );

  const activeAlerts = useMemo(() => {
    const active = sortedAlerts.filter((alert) => !ACCIDENT_CLOSED_STATES.has(getAccidentStatus(alert)));
    return dedupeAlertsByCase(active);
  }, [sortedAlerts]);

  const caseHistory = useMemo(() => {
    const closed = sortedAlerts.filter((alert) => ACCIDENT_CLOSED_STATES.has(getAccidentStatus(alert)));
    return dedupeAlertsByCase(closed);
  }, [sortedAlerts]);

  useEffect(() => {
    if (!activeAlerts.length) {
      setSelectedAlertId("");
      return;
    }
    if (!selectedAlertId || !activeAlerts.some((alert) => alert.id === selectedAlertId)) {
      setSelectedAlertId(activeAlerts[0].id);
    }
  }, [activeAlerts, selectedAlertId]);

  const selectedAlert = useMemo(
    () => activeAlerts.find((alert) => alert.id === selectedAlertId) || activeAlerts[0] || null,
    [activeAlerts, selectedAlertId]
  );

  const hospitalLatLng = useMemo(
    () =>
      getHospitalLocation(hospitalProfile, hospitalConfig, resources, { hospitalLocation: adminForm.hospitalLocation }) ||
      DEFAULT_CENTER,
    [adminForm.hospitalLocation, hospitalConfig, hospitalProfile, resources]
  );

  const hospitalDisplayName =
    String(
      readField(hospitalProfile, ["name", "hospitalName"], readField(hospitalConfig, ["hospitalName"], "")) ||
        adminForm.hospitalName ||
        "Hospital"
    ).trim() || "Hospital";

  const selectedCore = selectedAlert ? getAlertCoreFields(selectedAlert) : null;
  const assignedAmbulanceId = selectedCore?.ambulanceId || "";
  const assignedAmbulance = assignedAmbulanceId ? ambulanceLookupByRef.get(assignedAmbulanceId) || null : null;
  const accidentLatLng = selectedCore?.latLng || null;
  const ambulanceLatLng = assignedAmbulance ? getAmbulanceLocation(assignedAmbulance) : null;
  const distanceKm = haversineKm(ambulanceLatLng, accidentLatLng);
  const ambulanceSpeed = Number(readField(assignedAmbulance, ["speedKmph", "speed"], 45));
  const incomingCases = activeAlerts.slice(0, 8);
  const availableAmbulances = ambulances.filter(
    (ambulance) => normalizeStatus(readField(ambulance, ["status"], "AVAILABLE")) === "AVAILABLE"
  ).length;
  const emergencyDoctors = Number(readField(resources, ["emergencyDoctorsOnDuty"], 0));
  const icuBeds = Number(readField(resources, ["icuBedsAvailable"], 0));
  const bloodUnits = Number(readField(resources, ["bloodUnitsAvailable"], 0));
  const lockedSignals = systemLocks.filter(
    (item) => normalizeStatus(readField(item, ["status", "lockStatus"], "")) === "LOCKED"
  ).length;
  const latestTrafficCommands = [...trafficCommands]
    .sort((left, right) => toDateMs(readField(right, ["createdAt"], 0)) - toDateMs(readField(left, ["createdAt"], 0)))
    .slice(0, 5);
  const requiredSpecialty = selectedAlert ? getRequiredSpecialty(selectedAlert) : "";

  const hospitalOptions = useMemo(() => {
    const all = [...hospitals];
    if (hospitalProfile && Object.keys(hospitalProfile).length > 0) {
      all.push({ id: "hospital1", ...hospitalProfile });
    }

    const byId = new Map();
    all.forEach((item) => {
      const id = String(item?.id || readField(item, ["hospitalId", "id", "name"], "")).trim();
      if (!id) return;
      byId.set(id, item);
    });

    return [...byId.values()]
      .map((item) => {
        const id = String(item?.id || readField(item, ["hospitalId", "id", "name"], "")).trim();
        const name = String(readField(item, ["name", "hospitalName"], id)).trim() || id;
        const latLng = getHospitalLocation(item);
        const specialties = parseSpecialties(
          readField(item, ["specialties", "speciality", "departments", "services"], [])
        );
        const bloodInventory = normalizeBloodInventory(
          readField(item, ["bloodInventory", "bloodStock", "bloodUnitsByGroup"], {})
        );
        const bedsAvailable = Number(
          readField(item, ["icuBedsAvailable", "emergencyBedsAvailable", "bedsAvailable"], 0)
        );
        return {
          id,
          name,
          latLng,
          specialties,
          bloodInventory,
          bedsAvailable: Number.isFinite(bedsAvailable) ? bedsAvailable : 0,
          online: item?.online !== false
        };
      })
      .filter((item) => item.latLng);
  }, [hospitals, hospitalProfile]);

  const rankHospitalsForAlert = (alert) => {
    const core = getAlertCoreFields(alert);
    const chosenHospitalId = getChosenHospitalId(alert);
    const alertRequiredSpecialty = getRequiredSpecialty(alert);
    const ambulance = core.ambulanceId ? ambulanceLookupByRef.get(core.ambulanceId) || null : null;
    const ambulanceLatLng = ambulance ? getAmbulanceLocation(ambulance) : null;
    const referenceLatLng = ambulanceLatLng || core.latLng;

    return hospitalOptions
      .map((hospital) => {
        const bloodUnits =
          hospital.bloodInventory[core.bloodGroup] ??
          Number(readField(hospital, ["bloodUnitsAvailable"], 0)) ??
          0;
        const bloodMatch = core.bloodGroup === "UNKNOWN" ? true : bloodUnits > 0;
        const specialtyMatch = alertRequiredSpecialty ? hospital.specialties.includes(alertRequiredSpecialty) : true;
        const ambulanceDistanceKm = referenceLatLng ? haversineKm(referenceLatLng, hospital.latLng) : null;
        const incidentDistanceKm = core.latLng ? haversineKm(core.latLng, hospital.latLng) : null;
        const capacityReady = hospital.bedsAvailable > 0;
        const score =
          (bloodMatch ? 50 : 0) +
          (specialtyMatch ? 30 : 0) +
          (capacityReady ? 15 : 0) +
          (hospital.online ? 5 : -20) -
          (ambulanceDistanceKm ?? incidentDistanceKm ?? 1000) * 0.12;

        return {
          ...hospital,
          ambulanceDistanceKm,
          incidentDistanceKm,
          bloodUnits,
          bloodMatch,
          specialtyMatch,
          capacityReady,
          selected: hospital.id === chosenHospitalId,
          score
        };
      })
      .filter((item) => item.online)
      .sort((a, b) => {
        if (a.selected !== b.selected) return a.selected ? -1 : 1;
        if (b.score !== a.score) return b.score - a.score;
        return (a.ambulanceDistanceKm ?? a.incidentDistanceKm ?? Infinity) - (b.ambulanceDistanceKm ?? b.incidentDistanceKm ?? Infinity);
      });
  };

  const matchedHospitals = useMemo(() => {
    if (!selectedCore) return [];
    return rankHospitalsForAlert(selectedAlert);
  }, [ambulanceLookupByRef, hospitalOptions, selectedAlert, selectedCore]);

  const nearbyHospitalsByAlert = useMemo(() => {
    const next = new Map();
    activeAlerts.forEach((alert) => {
      next.set(alert.id, rankHospitalsForAlert(alert).slice(0, 4));
    });
    return next;
  }, [activeAlerts, ambulanceLookupByRef, hospitalOptions]);

  const selectedHospital = useMemo(
    () => matchedHospitals.find((item) => item.id === selectedHospitalId) || matchedHospitals[0] || null,
    [matchedHospitals, selectedHospitalId]
  );

  const prioritizedHospitals = useMemo(() => {
    if (!selectedHospital) return matchedHospitals;
    return [
      selectedHospital,
      ...matchedHospitals.filter((hospital) => hospital.id !== selectedHospital.id)
    ];
  }, [matchedHospitals, selectedHospital]);

  useEffect(() => {
    if (matchedHospitals.length === 0) {
      setSelectedHospitalId("");
      return;
    }
    const persistedHospitalId = getChosenHospitalId(selectedAlert);
    if (persistedHospitalId && matchedHospitals.some((item) => item.id === persistedHospitalId)) {
      if (selectedHospitalId !== persistedHospitalId) setSelectedHospitalId(persistedHospitalId);
      return;
    }
    if (!selectedHospitalId || !matchedHospitals.some((item) => item.id === selectedHospitalId)) {
      setSelectedHospitalId(matchedHospitals[0].id);
    }
  }, [matchedHospitals, selectedAlert, selectedHospitalId]);

  const onSaveAdmin = async () => {
    setIsSaving(true);
    setSaveMessage("");
    try {
      await setDoc(
        doc(db, "hospitalConfig", "main"),
        {
          hospitalName: adminForm.hospitalName.trim(),
          hospitalLocation: adminForm.hospitalLocation.trim(),
          doctorsList: parseListInput(adminForm.doctorsList),
          ambulanceFleet: parseListInput(adminForm.ambulanceFleet),
          updatedAt: serverTimestamp()
        },
        { merge: true }
      );
      setSaveMessage("Settings saved.");
    } catch (error) {
      setSaveMessage(`Save failed: ${error?.message || "Unknown error"}`);
    } finally {
      setIsSaving(false);
    }
  };

  const onUpdateHospitalStatus = async (alert, nextHospitalStatus) => {
    if (!alert || !CANONICAL_HOSPITAL_STATUSES.has(nextHospitalStatus)) return;
    setIsUpdatingHospitalStatus(true);
    setStatusMessage("");
    try {
      await setDoc(doc(db, "accidents", alert.id), buildCanonicalAccidentPatch(alert, { hospitalStatus: nextHospitalStatus }), {
        merge: true
      });
      setStatusMessage(`Hospital status synced as ${nextHospitalStatus}.`);
    } catch (error) {
      setStatusMessage(`Hospital status update failed: ${error?.message || "Unknown error"}`);
    } finally {
      setIsUpdatingHospitalStatus(false);
    }
  };

  const onAssignHospitalToAlert = async () => {
    if (!selectedAlert) return;
    const hospital = matchedHospitals.find((item) => item.id === selectedHospitalId);
    if (!hospital) {
      setStatusMessage("No hospital selected.");
      return;
    }

    setIsAssigningHospital(true);
    setStatusMessage("");
    try {
      await setDoc(
        doc(db, "accidents", selectedAlert.id),
        buildCanonicalAccidentPatch(selectedAlert, {
          assignedHospitalId: hospital.id,
          assignedHospitalName: hospital.name,
          assignedHospitalLat: hospital.latLng?.[0] ?? null,
          assignedHospitalLng: hospital.latLng?.[1] ?? null,
          requiredSpecialty: requiredSpecialty || null,
          requiredBloodGroup: selectedCore?.bloodGroup || null,
          hospitalStatus: "PREPARED"
        }),
        { merge: true }
      );
      setStatusMessage(`Assigned ${hospital.name} to case ${selectedAlert.id}.`);
    } catch (error) {
      setStatusMessage(`Hospital assignment failed: ${error?.message || "Unknown error"}`);
    } finally {
      setIsAssigningHospital(false);
    }
  };

  const onSelectHospital = async (alert, hospital) => {
    if (!alert || !hospital) return;
    setSelectedAlertId(alert.id);
    setSelectedHospitalId(hospital.id);

    const alertCore = getAlertCoreFields(alert);
    const alertRequiredSpecialty = getRequiredSpecialty(alert);
    const nextHospitalStatus = getHospitalStatus(alert) === "PENDING" ? "PREPARED" : getHospitalStatus(alert);

    setIsSendingHospitalSignal(true);
    setStatusMessage("");
    try {
      await setDoc(
        doc(db, "accidents", alert.id),
        buildCanonicalAccidentPatch(alert, {
          selectedHospitalId: hospital.id,
          selectedHospitalName: hospital.name,
          selectedHospitalLat: hospital.latLng?.[0] ?? null,
          selectedHospitalLng: hospital.latLng?.[1] ?? null,
          selectedHospitalSignal: "SELECTED",
          requiredSpecialty: alertRequiredSpecialty || null,
          requiredBloodGroup: alertCore.bloodGroup || null,
          hospitalStatus: nextHospitalStatus
        }),
        { merge: true }
      );
      setStatusMessage(`Hospital option sent to Firebase for ${hospital.name}.`);
    } catch (error) {
      setStatusMessage(`Hospital selection signal failed: ${error?.message || "Unknown error"}`);
    } finally {
      setIsSendingHospitalSignal(false);
    }
  };

  const onSelectHospitalForCurrentAlert = async (hospitalId) => {
    if (!selectedAlert) return;
    const hospital = matchedHospitals.find((item) => item.id === hospitalId);
    if (!hospital) return;
    await onSelectHospital(selectedAlert, hospital);
  };

  const onDeleteAlert = async (alertId) => {
    if (!window.confirm("Delete this emergency alert?")) return;

    setDeleteMessage("");
    try {
      const target = alerts.find((alert) => alert.id === alertId);
      if (!target) {
        setDeleteMessage("Alert not found in current snapshot.");
        return;
      }

      const targetCaseKey = caseKeyForAlert(target);
      const duplicateIds = alerts.filter((alert) => caseKeyForAlert(alert) === targetCaseKey).map((alert) => alert.id);
      await Promise.all(duplicateIds.map((id) => deleteDoc(doc(db, "accidents", id))));

      if (selectedAlertId === alertId) setSelectedAlertId("");
      setDeleteMessage(`Deleted ${duplicateIds.length} alert record(s) for this case.`);
    } catch (error) {
      const code = error?.code || "unknown";
      setDeleteMessage(
        code === "permission-denied"
          ? "Delete blocked by Firestore rules (permission-denied)."
          : `Delete failed: ${code}`
      );
    }
  };

  const onLocateAccident = (alert) => {
    const nextAccidentLatLng = getAccidentLocation(alert);
    const nextAssignedId = getAssignedAmbulanceId(alert);
    const ambulance = nextAssignedId ? ambulanceLookupByRef.get(nextAssignedId) || null : null;
    const nextAmbulanceLatLng = ambulance ? getAmbulanceLocation(ambulance) : null;

    setSelectedAlertId(alert.id);
    if (nextAccidentLatLng) {
      setLocateMessage("");
      setMapFocusRequest({
        id: `${alert.id}-accident-${Date.now()}`,
        points: nextAmbulanceLatLng ? [nextAccidentLatLng, nextAmbulanceLatLng] : [nextAccidentLatLng]
      });
      return;
    }

    if (!nextAmbulanceLatLng) {
      setLocateMessage("Accident location is not available in Firebase for this alert.");
      return;
    }

    setLocateMessage("Accident location missing. Centered on assigned ambulance instead.");
    setMapFocusRequest({
      id: `${alert.id}-ambulance-${Date.now()}`,
      points: [nextAmbulanceLatLng]
    });
  };

  const onLocateSelectedAccidentInMap = () => {
    if (!accidentLatLng) {
      setLocateMessage("Selected alert has no accident location in Firebase.");
      return;
    }

    setLocateMessage("");
    setMapFocusRequest({
      id: `${selectedAlert?.id || "selected"}-${Date.now()}`,
      points: ambulanceLatLng ? [accidentLatLng, ambulanceLatLng] : [accidentLatLng]
    });
  };

  useEffect(() => {
    let cancelled = false;

    const getRoute = async (startLat, startLng, endLat, endLng) => {
      const bases = ["https://router.project-osrm.org", "https://routing.openstreetmap.de/routed-car"];

      for (const base of bases) {
        try {
          const response = await fetch(
            `${base}/route/v1/driving/${startLng},${startLat};${endLng},${endLat}?overview=full&geometries=geojson&steps=false`
          );
          if (!response.ok) continue;
          const coordinates = (await response.json())?.routes?.[0]?.geometry?.coordinates;
          if (Array.isArray(coordinates) && coordinates.length >= 2) {
            return coordinates.map((item) => [item[1], item[0]]);
          }
        } catch {
          // Try next provider.
        }
      }

      return [[startLat, startLng], [endLat, endLng]];
    };

    const loadRoutes = async () => {
      const nextRoutes = {};

      for (const alert of activeAlerts) {
        const assignedId = getAssignedAmbulanceId(alert);
        const ambulance = assignedId ? ambulanceLookupByRef.get(assignedId) || null : null;
        const ambulancePosition = ambulance ? getAmbulanceLocation(ambulance) : null;
        if (!ambulancePosition) continue;

        const targetLatLng = getAccidentStatus(alert) === "PICKED_UP" ? hospitalLatLng : getAccidentLocation(alert);
        if (!targetLatLng) continue;

        const route = await getRoute(ambulancePosition[0], ambulancePosition[1], targetLatLng[0], targetLatLng[1]);
        if (route.length >= 2) {
          nextRoutes[alert.id] = route;
        }
      }

      if (!cancelled) setRoutes(nextRoutes);
    };

    loadRoutes();

    return () => {
      cancelled = true;
    };
  }, [activeAlerts, ambulanceLookupByRef, hospitalLatLng]);

  return (
    <div style={styles.page}>
      <header style={styles.header}>
        <h1 style={styles.title}>Hospital Emergency Command Dashboard</h1>
        <a href={ambulanceDashboardUrl} style={styles.link}>
          Open Ambulance Dashboard
        </a>
      </header>

      {(saveMessage || deleteMessage || locateMessage || statusMessage) && (
        <div style={styles.messageWrap}>
          {saveMessage && <div style={styles.message}>{saveMessage}</div>}
          {deleteMessage && <div style={styles.message}>{deleteMessage}</div>}
          {locateMessage && <div style={styles.message}>{locateMessage}</div>}
          {statusMessage && <div style={styles.message}>{statusMessage}</div>}
        </div>
      )}

      <section style={styles.section}>
        <div style={styles.kpiGrid}>
          <div style={styles.kpiCard}>
            <div style={styles.kpiLabel}>Active Cases</div>
            <div style={styles.kpiValue}>{activeAlerts.length}</div>
          </div>
          <div style={styles.kpiCard}>
            <div style={styles.kpiLabel}>Case History</div>
            <div style={styles.kpiValue}>{caseHistory.length}</div>
          </div>
          <div style={styles.kpiCard}>
            <div style={styles.kpiLabel}>Available Ambulances</div>
            <div style={styles.kpiValue}>{availableAmbulances}</div>
          </div>
          <div style={styles.kpiCard}>
            <div style={styles.kpiLabel}>Distance</div>
            <div style={styles.kpiValue}>{formatDistance(distanceKm)}</div>
          </div>
          <div style={styles.kpiCard}>
            <div style={styles.kpiLabel}>ETA</div>
            <div style={styles.kpiValue}>{estimateEtaMinutes(distanceKm, ambulanceSpeed)}</div>
          </div>
          <div style={styles.kpiCard}>
            <div style={styles.kpiLabel}>Locked Signals</div>
            <div style={styles.kpiValue}>{lockedSignals}</div>
          </div>
        </div>
      </section>

      <section style={styles.twoCol}>
        <div style={styles.section}>
          <h2 style={styles.subTitle}>Incoming Cases</h2>
          {incomingCases.length === 0 && <div style={styles.empty}>No incoming cases.</div>}
          {incomingCases.map((alert) => {
            const core = getAlertCoreFields(alert);
            const alertHospitals = nearbyHospitalsByAlert.get(alert.id) || [];
            const alertRequiredSpecialty = getRequiredSpecialty(alert);
            const chosenHospitalId = getChosenHospitalId(alert);
            const chosenHospitalName = String(
              readField(alert, ["selectedHospitalName", "assignedHospitalName"], "")
            ).trim();
            const alertAmbulance = core.ambulanceId ? ambulanceLookupByRef.get(core.ambulanceId) || null : null;
            const alertAmbulanceLatLng = alertAmbulance ? getAmbulanceLocation(alertAmbulance) : null;
            return (
              <div key={alert.id} style={styles.card}>
                <div style={styles.cardTitle}>{core.patientName}</div>
                <div style={styles.line}>Incident: {alert.id}</div>
                <div style={styles.line}>Blood Group: {core.bloodGroup}</div>
                <div style={styles.line}>Status: {core.status}</div>
                <div style={styles.line}>Ambulance: {core.ambulanceId || "Unassigned"}</div>
                <div style={styles.line}>Hospital: {core.hospitalStatus}</div>
                <div style={styles.line}>Specialty Needed: {alertRequiredSpecialty || "GENERAL"}</div>
                <div style={styles.line}>Selected Hospital: {chosenHospitalName || "Not selected yet"}</div>
                <div style={styles.actions}>
                  <button type="button" style={styles.btn} onClick={() => setSelectedAlertId(alert.id)}>
                    View
                  </button>
                  <button type="button" style={styles.btn} onClick={() => onLocateAccident(alert)}>
                    Locate
                  </button>
                  <button type="button" style={styles.btnWarn} onClick={() => onDeleteAlert(alert.id)}>
                    Delete
                  </button>
                </div>
                <div style={styles.actions}>
                  {["PENDING", "PREPARED", "ADMITTED", "DISCHARGED"].map((nextStatus) => (
                    <button
                      key={`${alert.id}-${nextStatus}`}
                      type="button"
                      style={styles.btn}
                      disabled={isUpdatingHospitalStatus}
                      onClick={() => onUpdateHospitalStatus(alert, nextStatus)}
                    >
                      {nextStatus}
                    </button>
                  ))}
                </div>
                <div style={styles.rankPanel}>
                  <div style={styles.rankTitle}>Available Hospitals For Selection</div>
                  {!core.ambulanceId && (
                    <div style={styles.empty}>No assigned ambulance found for this incident yet.</div>
                  )}
                  {core.ambulanceId && !alertAmbulanceLatLng && (
                    <div style={styles.empty}>Ambulance location is not available yet.</div>
                  )}
                  {core.ambulanceId && alertAmbulanceLatLng && alertHospitals.length === 0 && (
                    <div style={styles.empty}>No hospital coordinates are available.</div>
                  )}
                  {alertHospitals.map((hospital, index) => {
                    const isSelected = hospital.id === chosenHospitalId;
                    const isAssigned = String(readField(alert, ["assignedHospitalId"], "")).trim() === hospital.id;
                    return (
                      <div
                        key={`${alert.id}-${hospital.id}`}
                        style={{
                          ...styles.hospitalOptionRow,
                          ...(index === 0 ? styles.hospitalOptionRowTop : {}),
                          ...(isSelected ? styles.hospitalOptionRowSelected : {})
                        }}
                      >
                        <div style={styles.hospitalOptionRank}>#{index + 1}</div>
                        <div>
                          <div style={styles.hospitalOptionName}>{hospital.name}</div>
                          <div style={styles.hospitalMetaLine}>
                            Distance: {formatDistance(hospital.ambulanceDistanceKm ?? hospital.incidentDistanceKm)}
                          </div>
                          <div style={styles.hospitalMetaLine}>
                            Blood: {hospital.bloodMatch ? "YES" : "NO"} | Specialty:{" "}
                            {hospital.specialtyMatch ? "YES" : "NO"} | Beds: {hospital.bedsAvailable}
                          </div>
                        </div>
                        <div style={styles.hospitalOptionActions}>
                          <div style={styles.hospitalBadges}>
                            {isAssigned && <span style={styles.successBadge}>Assigned</span>}
                            {isSelected && !isAssigned && <span style={styles.infoBadge}>Selected</span>}
                            {index === 0 && <span style={styles.successBadge}>Best Match</span>}
                          </div>
                          <button
                            type="button"
                            style={isSelected ? styles.btnActive : styles.btn}
                            disabled={isSendingHospitalSignal}
                            onClick={() => onSelectHospital(alert, hospital)}
                          >
                            {isSelected ? "Selected" : "Select Hospital"}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        <div style={styles.section}>
          <h2 style={styles.subTitle}>Live Tracking</h2>
          <TrackingMap
            accidents={activeAlerts}
            ambulances={ambulances}
            routes={routes}
            hospital={{ lat: hospitalLatLng[0], lng: hospitalLatLng[1], name: hospitalDisplayName }}
            followAmbulanceRef={assignedAmbulanceId}
            focusRequest={mapFocusRequest}
            getAccidentLocation={getAccidentLocation}
            getAmbulanceLabel={getAmbulanceLabel}
            getAmbulanceLocation={getAmbulanceLocation}
            readField={readField}
            height={340}
          />
          <div style={styles.actions}>
            <button type="button" style={styles.btn} onClick={onLocateSelectedAccidentInMap}>
              Locate Selected Accident
            </button>
          </div>
          <div style={styles.matchPanel}>
            <h3 style={styles.matchTitle}>Hospital Selection For Current Case</h3>
            {!selectedAlert && <div style={styles.empty}>Select a case to fetch nearby hospitals.</div>}
            {selectedAlert && (
              <>
                <div style={styles.line}>Victim: {selectedCore?.patientName || "Unknown"}</div>
                <div style={styles.line}>Blood Group Needed: {selectedCore?.bloodGroup || "UNKNOWN"}</div>
                <div style={styles.line}>Specialty Needed: {requiredSpecialty || "GENERAL"}</div>
                {selectedHospital && (
                  <div style={styles.selectedHospitalSummary}>
                    Current Choice: {selectedHospital.name}
                  </div>
                )}
                {matchedHospitals.length === 0 && (
                  <div style={styles.empty}>No nearby hospital records with location found.</div>
                )}
                {matchedHospitals.length > 0 && (
                  <>
                    <div style={styles.hospitalList}>
                      {prioritizedHospitals.map((hospital, index) => (
                        <div
                          key={hospital.id}
                          style={{
                            ...styles.hospitalListCard,
                            ...(hospital.id === selectedHospitalId ? styles.hospitalListCardSelected : {})
                          }}
                        >
                          <div style={styles.hospitalListHeader}>
                            <div>
                              <div style={styles.hospitalOptionName}>{hospital.name}</div>
                              <div style={styles.hospitalMetaLine}>
                                Distance: {formatDistance(hospital.ambulanceDistanceKm ?? hospital.incidentDistanceKm)}
                              </div>
                            </div>
                            {index === 0 && <span style={styles.successBadge}>Top Match</span>}
                          </div>
                          <div style={styles.hospitalMetaLine}>
                            Blood: {hospital.bloodMatch ? "YES" : "NO"} | Specialty:{" "}
                            {hospital.specialtyMatch ? "YES" : "NO"} | Beds: {hospital.bedsAvailable}
                          </div>
                          <div style={styles.actions}>
                            <button
                              type="button"
                              style={hospital.id === selectedHospitalId ? styles.btnActive : styles.btn}
                              disabled={isSendingHospitalSignal}
                              onClick={() => onSelectHospitalForCurrentAlert(hospital.id)}
                            >
                              {hospital.id === selectedHospitalId ? "Selected" : "Select Hospital"}
                            </button>
                            <button
                              type="button"
                              style={styles.btn}
                              disabled={isAssigningHospital || selectedHospitalId !== hospital.id}
                              onClick={onAssignHospitalToAlert}
                            >
                              {isAssigningHospital && selectedHospitalId === hospital.id ? "Assigning..." : "Assign Hospital"}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </section>

      <section style={styles.twoCol}>
        <div style={styles.section}>
          <h2 style={styles.subTitle}>Resources</h2>
          <div style={styles.line}>ICU Beds: {icuBeds}</div>
          <div style={styles.line}>Emergency Doctors: {emergencyDoctors}</div>
          <div style={styles.line}>Blood Units: {bloodUnits}</div>
          <div style={styles.line}>Traffic Commands: {latestTrafficCommands.length}</div>
        </div>

        <div style={styles.section}>
          <h2 style={styles.subTitle}>Admin Settings</h2>
          <label style={styles.label}>
            Hospital Name
            <input
              style={styles.input}
              value={adminForm.hospitalName}
              onChange={(e) => setAdminForm((prev) => ({ ...prev, hospitalName: e.target.value }))}
            />
          </label>
          <label style={styles.label}>
            Hospital Location
            <input
              style={styles.input}
              value={adminForm.hospitalLocation}
              onChange={(e) => setAdminForm((prev) => ({ ...prev, hospitalLocation: e.target.value }))}
            />
          </label>
          <label style={styles.label}>
            Doctors List
            <textarea
              style={styles.textarea}
              value={adminForm.doctorsList}
              onChange={(e) => setAdminForm((prev) => ({ ...prev, doctorsList: e.target.value }))}
            />
          </label>
          <label style={styles.label}>
            Ambulance Fleet
            <textarea
              style={styles.textarea}
              value={adminForm.ambulanceFleet}
              onChange={(e) => setAdminForm((prev) => ({ ...prev, ambulanceFleet: e.target.value }))}
            />
          </label>
          <div style={styles.actions}>
            <button type="button" style={styles.btn} onClick={onSaveAdmin} disabled={isSaving}>
              {isSaving ? "Saving..." : "Save Settings"}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

const styles = {
  page: {
    minHeight: "100vh",
    background: "linear-gradient(145deg, #f8fafc 0%, #ecfeff 100%)",
    padding: 20,
    color: "#0f172a"
  },
  header: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
    flexWrap: "wrap",
    marginBottom: 14
  },
  title: { margin: 0, fontSize: 28 },
  link: {
    background: "#0f172a",
    color: "#fff",
    textDecoration: "none",
    borderRadius: 8,
    padding: "10px 12px",
    fontWeight: 700
  },
  messageWrap: { marginBottom: 12, display: "grid", gap: 6 },
  message: {
    padding: "8px 10px",
    border: "1px solid #cbd5e1",
    borderRadius: 8,
    background: "#fff"
  },
  section: {
    background: "#fff",
    border: "1px solid #dbeafe",
    borderRadius: 12,
    padding: 12,
    marginBottom: 12
  },
  subTitle: { margin: "0 0 10px 0" },
  twoCol: {
    display: "grid",
    gap: 12,
    gridTemplateColumns: "repeat(auto-fit,minmax(340px,1fr))"
  },
  kpiGrid: {
    display: "grid",
    gap: 10,
    gridTemplateColumns: "repeat(auto-fit,minmax(140px,1fr))"
  },
  kpiCard: { border: "1px solid #cbd5e1", borderRadius: 10, padding: 10, background: "#f8fafc" },
  kpiLabel: { fontSize: 12, color: "#475569" },
  kpiValue: { fontSize: 24, fontWeight: 700 },
  card: { border: "1px solid #d1d5db", borderRadius: 10, padding: 10, marginBottom: 8, background: "#f8fafc" },
  cardTitle: { fontWeight: 700, marginBottom: 6 },
  line: { fontSize: 13, marginBottom: 4 },
  actions: { display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 },
  matchPanel: {
    marginTop: 12,
    border: "1px solid #cbd5e1",
    borderRadius: 10,
    padding: 10,
    background: "#f8fafc"
  },
  rankPanel: {
    marginTop: 12,
    borderTop: "1px solid #e2e8f0",
    paddingTop: 12
  },
  rankTitle: {
    fontSize: 12,
    color: "#64748b",
    marginBottom: 8,
    fontWeight: 700,
    textTransform: "uppercase"
  },
  matchTitle: { margin: "0 0 8px 0", fontSize: 16 },
  selectedHospitalSummary: {
    marginBottom: 10,
    padding: "8px 10px",
    borderRadius: 8,
    background: "#eff6ff",
    border: "1px solid #bfdbfe",
    color: "#1e3a8a",
    fontWeight: 700
  },
  hospitalOptionRow: {
    display: "grid",
    gridTemplateColumns: "auto 1fr auto",
    gap: 10,
    alignItems: "center",
    padding: "8px 10px",
    borderRadius: 8,
    background: "#f8fafc",
    border: "1px solid #e2e8f0",
    marginBottom: 8
  },
  hospitalOptionRowTop: {
    background: "#ecfdf5",
    border: "1px solid #86efac"
  },
  hospitalOptionRowSelected: {
    boxShadow: "0 0 0 2px rgba(37, 99, 235, 0.12)"
  },
  hospitalOptionRank: {
    fontWeight: 700,
    color: "#334155"
  },
  hospitalOptionName: {
    fontWeight: 700,
    color: "#0f172a"
  },
  hospitalMetaLine: {
    fontSize: 12,
    color: "#64748b",
    marginTop: 2
  },
  hospitalOptionActions: {
    display: "grid",
    gap: 8,
    justifyItems: "end"
  },
  hospitalBadges: {
    display: "flex",
    gap: 6,
    flexWrap: "wrap",
    justifyContent: "flex-end"
  },
  successBadge: {
    fontSize: 11,
    fontWeight: 700,
    padding: "3px 7px",
    borderRadius: 999,
    background: "#dcfce7",
    color: "#166534"
  },
  infoBadge: {
    fontSize: 11,
    fontWeight: 700,
    padding: "3px 7px",
    borderRadius: 999,
    background: "#dbeafe",
    color: "#1d4ed8"
  },
  hospitalList: {
    display: "grid",
    gap: 10
  },
  hospitalListCard: {
    border: "1px solid #d1d5db",
    borderRadius: 10,
    padding: 10,
    background: "#fff"
  },
  hospitalListCardSelected: {
    border: "1px solid #3b82f6",
    boxShadow: "0 0 0 2px rgba(59, 130, 246, 0.12)"
  },
  hospitalListHeader: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 8,
    marginBottom: 6
  },
  btn: {
    border: "1px solid #1d4ed8",
    borderRadius: 8,
    padding: "6px 10px",
    background: "#fff",
    color: "#1d4ed8",
    cursor: "pointer"
  },
  btnActive: {
    border: "1px solid #1d4ed8",
    borderRadius: 8,
    padding: "6px 10px",
    background: "#1d4ed8",
    color: "#fff",
    cursor: "pointer"
  },
  btnWarn: {
    border: "1px solid #b91c1c",
    borderRadius: 8,
    padding: "6px 10px",
    background: "#fff",
    color: "#b91c1c",
    cursor: "pointer"
  },
  label: { display: "grid", gap: 4, marginBottom: 8, fontSize: 13 },
  input: { border: "1px solid #d1d5db", borderRadius: 8, padding: "8px 10px" },
  textarea: { border: "1px solid #d1d5db", borderRadius: 8, padding: "8px 10px", minHeight: 72, resize: "vertical" },
  empty: { color: "#64748b" }
};
