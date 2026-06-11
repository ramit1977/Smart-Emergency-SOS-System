import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { collection, deleteDoc, doc, onSnapshot, serverTimestamp, setDoc } from "firebase/firestore";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import iconRetinaUrl from "leaflet/dist/images/marker-icon-2x.png";
import iconUrl from "leaflet/dist/images/marker-icon.png";
import shadowUrl from "leaflet/dist/images/marker-shadow.png";
import ambulanceIcon from "./assets/ambulance.png";
import crashIcon from "./assets/crash.png";
import hospitalIcon from "./assets/hospital.png";
import TrackingMap from "./TrackingMap";
import { db } from "./firebase";

L.Icon.Default.mergeOptions({
  iconRetinaUrl,
  iconUrl,
  shadowUrl
});

const DEFAULT_CENTER = [12.9716, 77.5946];
const CLOSED_STATES = new Set(["RESOLVED", "CLOSED", "COMPLETED", "DISCHARGED", "CANCELLED"]);
const HOSPITAL_DOC_ID = "hospital1";
const RESOURCE_MANAGEMENT_PIN = (process.env.REACT_APP_HOSPITAL_RESOURCE_PIN || "").trim();

const normalizeStatus = (value) => (typeof value === "string" ? value.trim().toUpperCase() : "");

const readField = (obj, keys, fallback = "") => {
  for (const key of keys) {
    if (obj && obj[key] != null && obj[key] !== "") return obj[key];
  }
  return fallback;
};

const readNestedField = (obj, path, fallback = "") => {
  const value = path.reduce((current, key) => (current == null ? undefined : current[key]), obj);
  return value != null && value !== "" ? value : fallback;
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
      [
        "lat",
        "latitude",
        "_lat",
        "locationLat",
        "accidentLat",
        "currentLat",
        "currentLatitude",
        "gpsLat",
        "liveLat",
        "lastLat"
      ],
      Number.NaN
    )
  );
  const lng = Number(
    readField(
      source,
      [
        "lng",
        "lon",
        "long",
        "longitude",
        "_long",
        "locationLng",
        "accidentLng",
        "currentLng",
        "currentLongitude",
        "gpsLng",
        "liveLng",
        "lastLng"
      ],
      Number.NaN
    )
  );
  if (Number.isFinite(lat) && Number.isFinite(lng)) return [lat, lng];
  return null;
};

const getAccidentLocation = (alert) => {
  const nested =
    asLatLng(alert?.accidentLocation) ||
    asLatLng(alert?.location) ||
    asLatLng(alert?.coordinates) ||
    asLatLng(alert?.geoPoint);
  if (nested) return nested;
  return asLatLng(alert);
};

const getHospitalLocation = (...sources) => {
  for (const source of sources) {
    if (!source) continue;

    const explicit = asLatLng({
      lat: readField(source, ["hospitalLat", "hospitalLatitude", "lat", "latitude"], Number.NaN),
      lng: readField(source, ["hospitalLng", "hospitalLon", "hospitalLong", "hospitalLongitude", "lng", "longitude"], Number.NaN)
    });
    if (explicit) return explicit;

    const nested =
      asLatLng(source?.hospitalLocation) ||
      asLatLng(source?.hospitalCoordinates) ||
      asLatLng(source?.location);
    if (nested) return nested;

    const direct = asLatLng(source);
    if (direct) return direct;
  }

  return null;
};

const getAssignedAmbulanceRef = (alert) =>
  String(
    readField(alert, ["assignedAmbulanceId", "ambulanceId", "assignedAmbulance", "assignedAmbulanceNo"], "")
  ).trim();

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
    status: normalizeStatus(readField(alert, ["accidentStatus", "status"], "PENDING")),
    assignedAmbulanceRef: getAssignedAmbulanceRef(alert) || "Not assigned",
    latLng,
    locationText
  };
};

const getInsuranceInfo = (alert) => {
  const nestedInsurance =
    readField(alert, ["insuranceInfo", "insuranceDetails", "insurance"], null) ||
    readNestedField(alert, ["patientDetails", "insurance"], null) ||
    readNestedField(alert, ["medicalInfo", "insurance"], null);

  const provider = String(
    readField(
      nestedInsurance,
      ["provider", "providerName", "company", "companyName", "insuranceProvider", "insuranceCompany", "insurer", "insurerName", "name"],
      readField(alert, ["insuranceProvider", "insuranceCompany", "insurer", "providerName", "companyName", "insurerName"], "")
    )
  ).trim();

  const policyNumber = String(
    readField(
      nestedInsurance,
      ["policyNumber", "policyNo", "policyId", "insuranceId", "policy_code", "policyCode"],
      readField(alert, ["policyNumber", "policyNo", "insuranceId", "policy_code", "policyCode"], "")
    )
  ).trim();

  const memberId = String(
    readField(
      nestedInsurance,
      [
        "memberId",
        "memberID",
        "subscriberId",
        "subscriberID",
        "cardNumber",
        "memberNumber",
        "subscriberNumber",
        "insuranceMemberId"
      ],
      readField(alert, ["memberId", "subscriberId", "cardNumber", "memberNumber", "subscriberNumber", "insuranceMemberId"], "")
    )
  ).trim();

  const planName = String(
    readField(
      nestedInsurance,
      ["planName", "plan", "coveragePlan", "policyType", "policyName", "packageName", "insurancePlan"],
      readField(alert, ["planName", "coveragePlan", "policyType", "policyName", "packageName", "insurancePlan"], "")
    )
  ).trim();

  const coverageStatus = String(
    readField(
      nestedInsurance,
      ["status", "coverageStatus", "verificationStatus", "insuranceStatus"],
      readField(alert, ["insuranceStatus", "coverageStatus", "verificationStatus"], "")
    )
  ).trim();

  return {
    provider,
    policyNumber,
    memberId,
    planName,
    coverageStatus,
    hasInsuranceInfo: Boolean(provider || policyNumber || memberId || planName || coverageStatus)
  };
};

const getEmergencyContactDetails = (alert) => {
  const nestedContacts =
    readField(alert, ["familyContacts", "emergencyContacts", "contacts", "family"], null) ||
    readNestedField(alert, ["patientDetails", "familyContacts"], null) ||
    readNestedField(alert, ["medicalInfo", "familyContacts"], null);

  if (Array.isArray(nestedContacts)) {
    const firstContact = nestedContacts.find(Boolean);
    if (typeof firstContact === "string") return firstContact.trim() || "Not available";
    if (firstContact && typeof firstContact === "object") {
      const name = String(readField(firstContact, ["name", "fullName"], "")).trim();
      const relation = String(readField(firstContact, ["relation", "relationship"], "")).trim();
      const phone = String(readField(firstContact, ["phone", "mobile", "contact", "number"], "")).trim();
      return [name, relation, phone].filter(Boolean).join(" - ") || "Not available";
    }
  }

  return (
    [
      readField(alert, ["emergencyContactName", "guardianName", "familyMemberName"], ""),
      readField(alert, ["emergencyContactRelation", "guardianRelation", "familyRelation"], ""),
      readField(alert, ["emergencyContact", "contact", "guardianContact", "familyContact"], "")
    ]
      .map((item) => String(item || "").trim())
      .filter(Boolean)
      .join(" - ") || "Not available"
  );
};

const getAmbulanceLocation = (ambulance) => {
  const nested =
    asLatLng(ambulance?.currentLocation) ||
    asLatLng(ambulance?.liveLocation) ||
    asLatLng(ambulance?.lastKnownLocation) ||
    asLatLng(ambulance?.gpsLocation) ||
    asLatLng(ambulance?.gps) ||
    asLatLng(ambulance?.latestLocation) ||
    asLatLng(ambulance?.location) ||
    asLatLng(ambulance?.coordinates) ||
    asLatLng(ambulance?.position) ||
    asLatLng(ambulance?.currentCoordinates);
  if (nested) return nested;
  return asLatLng(ambulance);
};

const getAmbulanceLabel = (ambulance) =>
  String(
    readField(ambulance, ["ambulanceId", "vehicleNo", "vehicleNumber", "registrationNumber", "name", "id"], "Ambulance")
  );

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

const parseListInput = (value) =>
  value
    .split(/[\n,]/g)
    .map((x) => x.trim())
    .filter(Boolean);

const ensureList = (value) => {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (typeof value === "string") return parseListInput(value);
  return [];
};

const formatListInput = (value) => ensureList(value).join(", ");

const parseOptionalNumberInput = (value) => {
  if (value === "" || value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const formatTimestamp = (value) => {
  const ms = toDateMs(value);
  return ms ? new Date(ms).toLocaleString() : "Not yet synced";
};

const isFiniteCoordinate = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;

const validateHospitalForm = (form) => {
  const errors = [];
  const name = String(form?.name || "").trim();
  const lat = Number(form?.lat);
  const lng = Number(form?.lng);
  const availableBeds = parseOptionalNumberInput(form?.availableBeds);
  const icuBeds = parseOptionalNumberInput(form?.icuBeds);

  if (!name) errors.push("Hospital name is required.");
  if (!isFiniteCoordinate(lat, -90, 90)) errors.push("Latitude must be a number between -90 and 90.");
  if (!isFiniteCoordinate(lng, -180, 180)) errors.push("Longitude must be a number between -180 and 180.");
  if (availableBeds != null && availableBeds < 0) errors.push("Available beds cannot be negative.");
  if (icuBeds != null && icuBeds < 0) errors.push("ICU beds cannot be negative.");

  return {
    isValid: errors.length === 0,
    errors,
    values: {
      name,
      lat,
      lng,
      availableBeds,
      icuBeds
    }
  };
};

const buildHospitalForm = (profile = {}, resources = {}, config = {}) => {
  const latLng = getHospitalLocation(profile, resources, config) || DEFAULT_CENTER;

  return {
    name: String(readField(profile, ["name", "hospitalName"], readField(config, ["hospitalName"], ""))).trim(),
    lat: String(latLng[0]),
    lng: String(latLng[1]),
    bloodGroups: formatListInput(readField(profile, ["bloodGroups", "bloodBank"], readField(resources, ["bloodGroups"], []))),
    specialists: formatListInput(readField(profile, ["specialists"], [])),
    qualifiedDoctors: formatListInput(
      readField(profile, ["qualifiedDoctors", "doctors"], readField(config, ["doctorsList"], []))
    ),
    availableBeds: String(readField(profile, ["availableBeds"], "")),
    icuBeds: String(readField(profile, ["icuBeds"], readField(resources, ["icuBedsAvailable"], ""))),
    emergencyReady: Boolean(readField(profile, ["emergencyReady"], false)),
    capabilityDetails: String(readField(profile, ["capabilityDetails"], ""))
  };
};

const caseKeyForAlert = (alert) => {
  const explicitId = readField(alert, ["caseId", "incidentId", "alertId", "requestId", "tripId"], "");
  if (explicitId) return `id:${String(explicitId)}`;

  const core = getAlertCoreFields(alert);
  const patient = core.patientName.trim().toLowerCase();
  const status = core.status;
  const loc = core.latLng;
  const locKey = loc ? `${loc[0].toFixed(3)},${loc[1].toFixed(3)}` : "no-location";

  return `fallback:${patient}|${locKey}|${status}`;
};

const dedupeAlertsByCase = (items) => {
  const seen = new Set();
  const unique = [];

  for (const item of items) {
    const key = caseKeyForAlert(item);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }

  return unique;
};

const useIsNarrowScreen = (breakpoint = 960) => {
  const [isNarrowScreen, setIsNarrowScreen] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.innerWidth < breakpoint;
  });

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onResize = () => {
      setIsNarrowScreen(window.innerWidth < breakpoint);
    };
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [breakpoint]);

  return isNarrowScreen;
};

export default function HospitalDashboard() {
  const [alerts, setAlerts] = useState([]);
  const [ambulances, setAmbulances] = useState([]);
  const [hospitals, setHospitals] = useState([]);
  const [resources, setResources] = useState({});
  const [hospitalConfig, setHospitalConfig] = useState({});
  const [hospitalProfile, setHospitalProfile] = useState({});
  const [systemLocks, setSystemLocks] = useState([]);
  const [hospitalForm, setHospitalForm] = useState(() => buildHospitalForm());
  const [selectedAlertId, setSelectedAlertId] = useState("");
  const [saveMessage, setSaveMessage] = useState("");
  const [deleteMessage, setDeleteMessage] = useState("");
  const [locateMessage, setLocateMessage] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [isHospitalFormDirty, setIsHospitalFormDirty] = useState(false);
  const [isEditingHospitalForm, setIsEditingHospitalForm] = useState(false);
  const [isResourceManagementAuthorized, setIsResourceManagementAuthorized] = useState(false);
  const [resourceAccessMessage, setResourceAccessMessage] = useState("");
  const [syncIssues, setSyncIssues] = useState([]);
  const [isResourceManagementOpen, setIsResourceManagementOpen] = useState(false);
  const [routes, setRoutes] = useState({});
  const [mapFocusRequest, setMapFocusRequest] = useState(null);
  const hasHydratedHospitalForm = useRef(false);
  const routeCacheRef = useRef(new Map());
  const ambulanceDashboardUrl = process.env.REACT_APP_AMBULANCE_DASHBOARD_URL || "/";
  const isNarrowScreen = useIsNarrowScreen();

  const clearSyncIssue = useCallback((key) => {
    setSyncIssues((current) => current.filter((item) => item !== key));
  }, []);

  const addSyncIssue = useCallback((key) => {
    setSyncIssues((current) => (current.includes(key) ? current : [...current, key]));
  }, []);

  useEffect(() => {
    const unsubAlerts = onSnapshot(
      collection(db, "accidents"),
      (snap) => {
        clearSyncIssue("accidents");
        setAlerts(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      },
      () => addSyncIssue("accidents")
    );
    const unsubAmbulances = onSnapshot(
      collection(db, "ambulances"),
      (snap) => {
        clearSyncIssue("ambulances");
        setAmbulances(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      },
      () => addSyncIssue("ambulances")
    );
    const unsubResources = onSnapshot(
      doc(db, "hospitalResources", "main"),
      (snap) => {
        clearSyncIssue("hospital resources");
        setResources(snap.exists() ? snap.data() : {});
      },
      () => addSyncIssue("hospital resources")
    );
    const unsubHospitals = onSnapshot(
      collection(db, "hospitals"),
      (snap) => {
        clearSyncIssue("hospitals");
        setHospitals(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      },
      () => addSyncIssue("hospitals")
    );
    const unsubHospitalProfile = onSnapshot(
      doc(db, "hospitals", HOSPITAL_DOC_ID),
      (snap) => {
        clearSyncIssue("hospital profile");
        setHospitalProfile(snap.exists() ? snap.data() : {});
      },
      () => addSyncIssue("hospital profile")
    );
    const unsubSystemLocks = onSnapshot(
      collection(db, "system_locks"),
      (snap) => {
        clearSyncIssue("system locks");
        setSystemLocks(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      },
      () => addSyncIssue("system locks")
    );
    const unsubAdmin = onSnapshot(
      doc(db, "hospitalConfig", "main"),
      (snap) => {
        clearSyncIssue("hospital config");
        setHospitalConfig(snap.exists() ? snap.data() : {});
      },
      () => addSyncIssue("hospital config")
    );
    return () => {
      unsubAlerts();
      unsubAmbulances();
      unsubResources();
      unsubHospitals();
      unsubHospitalProfile();
      unsubSystemLocks();
      unsubAdmin();
    };
  }, [addSyncIssue, clearSyncIssue]);

  useEffect(() => {
    if (hasHydratedHospitalForm.current && isHospitalFormDirty) return;
    setHospitalForm(buildHospitalForm(hospitalProfile, resources, hospitalConfig));
    hasHydratedHospitalForm.current = true;
  }, [hospitalConfig, hospitalProfile, isHospitalFormDirty, resources]);

  useEffect(() => {
    if (!isResourceManagementOpen) return;

    const scrollToResourceManagement = () => {
      const section = document.getElementById("hospital-resource-management");
      if (section) {
        section.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    };

    const timer = window.setTimeout(scrollToResourceManagement, 100);
    return () => window.clearTimeout(timer);
  }, [isResourceManagementOpen]);

  const ambulanceLookupByRef = useMemo(() => {
    const map = new Map();
    ambulances.forEach((amb) => {
      const keys = [
        amb.id,
        readField(amb, ["ambulanceId", "vehicleNo", "vehicleNumber", "registrationNumber", "name"], "")
      ]
        .map((k) => String(k || "").trim())
        .filter(Boolean);
      keys.forEach((k) => map.set(k, amb));
    });
    return map;
  }, [ambulances]);

  const sortedAlerts = useMemo(() => {
    return [...alerts].sort((a, b) => {
      const aTime = toDateMs(readField(a, ["updatedAt", "timestamp", "createdAt", "reportedAt"], 0));
      const bTime = toDateMs(readField(b, ["updatedAt", "timestamp", "createdAt", "reportedAt"], 0));
      return bTime - aTime;
    });
  }, [alerts]);

  const activeAlerts = useMemo(() => {
    const active = sortedAlerts.filter((alert) => {
      const status = normalizeStatus(readField(alert, ["accidentStatus", "status"], "PENDING"));
      return !CLOSED_STATES.has(status);
    });
    return dedupeAlertsByCase(active);
  }, [sortedAlerts]);

  const caseHistory = useMemo(() => {
    const closed = sortedAlerts.filter((alert) => {
      const accidentStatus = normalizeStatus(readField(alert, ["accidentStatus", "status"], ""));
      const hospitalStatus = normalizeStatus(readField(alert, ["hospitalStatus"], ""));
      return CLOSED_STATES.has(accidentStatus) || CLOSED_STATES.has(hospitalStatus);
    });
    return dedupeAlertsByCase(closed);
  }, [sortedAlerts]);

  useEffect(() => {
    if (!activeAlerts.length) {
      setSelectedAlertId("");
      return;
    }
    if (!selectedAlertId || !activeAlerts.some((a) => a.id === selectedAlertId)) {
      setSelectedAlertId(activeAlerts[0].id);
    }
  }, [activeAlerts, selectedAlertId]);

  const selectedAlert = useMemo(
    () => activeAlerts.find((alert) => alert.id === selectedAlertId) || activeAlerts[0] || null,
    [activeAlerts, selectedAlertId]
  );

  const hospitalLatLng = useMemo(
    () =>
      getHospitalLocation(
        hospitalProfile,
        hospitalConfig,
        resources,
        { lat: hospitalForm.lat, lng: hospitalForm.lng }
      ) || DEFAULT_CENTER,
    [hospitalConfig, hospitalForm.lat, hospitalForm.lng, hospitalProfile, resources]
  );
  const hospitalDisplayName =
    String(
      readField(hospitalProfile, ["name", "hospitalName"], readField(hospitalConfig, ["hospitalName"], "")) ||
        hospitalForm.name ||
        "Hospital"
    ).trim() || "Hospital";
  const mapHospitals = useMemo(() => {
    const normalized = hospitals
      .map((item) => {
        const latLng = getHospitalLocation(item);
        if (!latLng) return null;
        return {
          id: item.id,
          name: String(readField(item, ["name", "hospitalName"], item.id || "Hospital")).trim() || "Hospital",
          lat: latLng[0],
          lng: latLng[1]
        };
      })
      .filter(Boolean);

    if (normalized.length) return normalized;

    return [{ id: HOSPITAL_DOC_ID, name: hospitalDisplayName, lat: hospitalLatLng[0], lng: hospitalLatLng[1] }];
  }, [hospitalDisplayName, hospitalLatLng, hospitals]);
  const trackingAmbulances = useMemo(
    () =>
      ambulances.map((amb) => {
        const latLng = getAmbulanceLocation(amb);
        return {
          ...amb,
          lat: latLng ? latLng[0] : null,
          lng: latLng ? latLng[1] : null,
          label: getAmbulanceLabel(amb),
          liveStatus: normalizeStatus(readField(amb, ["status"], "UNKNOWN")) || "UNKNOWN"
        };
      }),
    [ambulances]
  );
  const selectedCore = selectedAlert ? getAlertCoreFields(selectedAlert) : null;
  const selectedInsurance = selectedAlert ? getInsuranceInfo(selectedAlert) : null;
  const assignedAmbulanceId = selectedCore ? selectedCore.assignedAmbulanceRef : "";
  const assignedAmbulance = assignedAmbulanceId ? ambulanceLookupByRef.get(assignedAmbulanceId) || null : null;
  const accidentLatLng = selectedCore ? selectedCore.latLng : null;
  const ambulanceLatLng = assignedAmbulance ? getAmbulanceLocation(assignedAmbulance) : null;
  const distanceKm = haversineKm(ambulanceLatLng, accidentLatLng);
  const ambulanceSpeed = Number(readField(assignedAmbulance, ["speedKmph", "speed"], 45));
  const incomingCases = activeAlerts.slice(0, 8);
  const hasAssignedAmbulance = activeAlerts.some((alert) => {
    const assignedRef = getAssignedAmbulanceRef(alert);
    return Boolean(assignedRef && assignedRef.toLowerCase() !== "not assigned");
  });
  const hasEmergencyAmbulanceActivity = incomingCases.length > 0 || hasAssignedAmbulance;
  const availableAmbulances = ambulances.filter(
    (amb) => normalizeStatus(readField(amb, ["status"], "AVAILABLE")) === "AVAILABLE"
  ).length;
  const bloodGroups = ensureList(readField(hospitalProfile, ["bloodGroups", "bloodBank"], hospitalForm.bloodGroups));
  const specialists = ensureList(readField(hospitalProfile, ["specialists"], hospitalForm.specialists));
  const qualifiedDoctors = ensureList(
    readField(hospitalProfile, ["qualifiedDoctors", "doctors"], hospitalForm.qualifiedDoctors)
  );
  const availableBeds = Number(readField(hospitalProfile, ["availableBeds"], 0) || 0);
  const icuBeds = Number(readField(hospitalProfile, ["icuBeds"], readField(resources, ["icuBedsAvailable"], 0)) || 0);
  const emergencyReady = Boolean(readField(hospitalProfile, ["emergencyReady"], false));
  const hospitalFormValidation = useMemo(() => validateHospitalForm(hospitalForm), [hospitalForm]);

  const persistHospitalResources = useCallback(async (overrideForm) => {
    const nextForm = overrideForm || hospitalForm;
    const validation = validateHospitalForm(nextForm);
    if (!validation.isValid) {
      setSaveMessage(validation.errors[0] || "Please correct the hospital details before saving.");
      return;
    }

    const { name, lat, lng, availableBeds: parsedAvailableBeds, icuBeds: parsedIcuBeds } = validation.values;
    const bloodGroupList = parseListInput(nextForm.bloodGroups);
    const specialistList = parseListInput(nextForm.specialists);
    const doctorList = parseListInput(nextForm.qualifiedDoctors);

    setIsSaving(true);
    setSaveMessage("Saving hospital resources...");
    try {
      await setDoc(
        doc(db, "hospitals", HOSPITAL_DOC_ID),
        {
          name,
          hospitalName: name,
          lat,
          lng,
          hospitalLocation: { lat, lng },
          bloodGroups: bloodGroupList,
          bloodBank: bloodGroupList,
          specialists: specialistList,
          qualifiedDoctors: doctorList,
          doctors: doctorList,
          availableBeds: parsedAvailableBeds,
          icuBeds: parsedIcuBeds,
          emergencyReady: Boolean(nextForm.emergencyReady),
          capabilityDetails: nextForm.capabilityDetails.trim(),
          lastUpdatedAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        },
        { merge: true }
      );
      setIsHospitalFormDirty(false);
      setIsEditingHospitalForm(false);
      setSaveMessage("Hospital resources synced live.");
      setIsResourceManagementOpen(false);
      if (window.location.hash === "#hospital-resource-management") {
        window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
      }
    } catch (error) {
      setSaveMessage(`Save failed: ${error?.message || "Unknown error"}`);
    } finally {
      setIsSaving(false);
    }
  }, [hospitalForm]);

  const updateHospitalFormField = (field, value) => {
    setHospitalForm((current) => ({ ...current, [field]: value }));
    setIsHospitalFormDirty(true);
  };

  const startEditingHospitalForm = () => {
    setSaveMessage("");
    setHospitalForm(buildHospitalForm(hospitalProfile, resources, hospitalConfig));
    setIsHospitalFormDirty(false);
    setIsEditingHospitalForm(true);
  };

  const cancelEditingHospitalForm = () => {
    setHospitalForm(buildHospitalForm(hospitalProfile, resources, hospitalConfig));
    setIsHospitalFormDirty(false);
    setIsEditingHospitalForm(false);
    setSaveMessage("");
  };

  const openResourceManagement = () => {
    if (isResourceManagementOpen) {
      setIsResourceManagementOpen(false);
      setResourceAccessMessage("");
      if (window.location.hash === "#hospital-resource-management") {
        window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
      }
      return;
    }

    if (!RESOURCE_MANAGEMENT_PIN) {
      setResourceAccessMessage("Hospital resource access is disabled until REACT_APP_HOSPITAL_RESOURCE_PIN is configured.");
      return;
    }

    if (isResourceManagementAuthorized) {
      setResourceAccessMessage("Hospital resource management unlocked for this session.");
      setIsResourceManagementOpen(true);
      if (window.location.hash !== "#hospital-resource-management") {
        window.location.hash = "hospital-resource-management";
      }
      window.setTimeout(() => {
        const section = document.getElementById("hospital-resource-management");
        if (section) {
          section.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      }, 100);
      return;
    }

    const enteredPin = window.prompt("Enter the hospital resource access passcode:");
    if (enteredPin == null) return;
    if (enteredPin.trim() !== RESOURCE_MANAGEMENT_PIN) {
      setResourceAccessMessage("Incorrect passcode. Resource management remains locked.");
      return;
    }

    setIsResourceManagementAuthorized(true);
    setResourceAccessMessage("Hospital resource management unlocked for this session.");
    setIsResourceManagementOpen(true);
    if (window.location.hash !== "#hospital-resource-management") {
      window.location.hash = "hospital-resource-management";
    }
    window.setTimeout(() => {
      const section = document.getElementById("hospital-resource-management");
      if (section) {
        section.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }, 100);
  };

  const lockResourceManagement = () => {
    setIsResourceManagementAuthorized(false);
    setIsResourceManagementOpen(false);
    setIsEditingHospitalForm(false);
    setIsHospitalFormDirty(false);
    setHospitalForm(buildHospitalForm(hospitalProfile, resources, hospitalConfig));
    setResourceAccessMessage("Hospital resource management locked for this session.");
    if (window.location.hash === "#hospital-resource-management") {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    }
  };

  const onDeleteAlert = async (alertId) => {
    const shouldDelete = window.confirm("Delete this emergency alert?");
    if (!shouldDelete) return;

    setDeleteMessage("");
    try {
      const target = alerts.find((a) => a.id === alertId);
      if (!target) {
        setDeleteMessage("Alert not found in current snapshot.");
        return;
      }

      const targetCaseKey = caseKeyForAlert(target);
      const duplicateIds = alerts
        .filter((a) => caseKeyForAlert(a) === targetCaseKey)
        .map((a) => a.id);

      await Promise.all(duplicateIds.map((id) => deleteDoc(doc(db, "accidents", id))));

      if (selectedAlertId === alertId) setSelectedAlertId("");
      setDeleteMessage(`Deleted ${duplicateIds.length} alert record(s) for this case.`);
    } catch (error) {
      const code = error?.code || "unknown";
      if (code === "permission-denied") {
        setDeleteMessage("Delete blocked by Firestore rules (permission-denied).");
      } else {
        setDeleteMessage(`Delete failed: ${code}`);
      }
    }
  };

  const onLocateAccident = (alert) => {
    const accidentLatLng = getAccidentLocation(alert);
    const assignedRef = getAssignedAmbulanceRef(alert);
    const ambulance = assignedRef ? ambulanceLookupByRef.get(assignedRef) || null : null;
    const ambulanceLatLng = ambulance ? getAmbulanceLocation(ambulance) : null;

    setSelectedAlertId(alert.id);
    if (accidentLatLng) {
      setLocateMessage("");
      setMapFocusRequest({
        id: `${alert.id}-accident-${Date.now()}`,
        points: ambulanceLatLng ? [accidentLatLng, ambulanceLatLng] : [accidentLatLng]
      });
      return;
    }

    if (!ambulanceLatLng) {
      setLocateMessage("Accident location is not available in Firebase for this alert.");
      return;
    }

    setLocateMessage("Accident location missing. Centered on assigned ambulance instead.");
    setMapFocusRequest({
      id: `${alert.id}-ambulance-${Date.now()}`,
      points: [ambulanceLatLng]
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
    const getRoute = async (startLat, startLng, endLat, endLng, allowDirectFallback = true) => {
      const bases = ["https://router.project-osrm.org", "https://routing.openstreetmap.de/routed-car"];

      const getNearestRoadPoint = async (base, lat, lng) => {
        try {
          const res = await fetch(`${base}/nearest/v1/driving/${lng},${lat}?number=1`);
          if (!res.ok) return [lat, lng];
          const data = await res.json();
          const loc = data?.waypoints?.[0]?.location;
          return Array.isArray(loc) && loc.length >= 2 ? [loc[1], loc[0]] : [lat, lng];
        } catch {
          return [lat, lng];
        }
      };

      for (const base of bases) {
        try {
          const [roadStartLat, roadStartLng] = await getNearestRoadPoint(base, startLat, startLng);
          const [roadEndLat, roadEndLng] = await getNearestRoadPoint(base, endLat, endLng);
          const routeRes = await fetch(
            `${base}/route/v1/driving/${roadStartLng},${roadStartLat};${roadEndLng},${roadEndLat}?overview=full&geometries=geojson&alternatives=true&steps=false`
          );
          if (!routeRes.ok) continue;

          const data = await routeRes.json();
          if (!Array.isArray(data.routes) || data.routes.length === 0) continue;

          const shortest = data.routes.reduce((best, current) => {
            if (!best) return current;
            return (current.distance ?? Infinity) < (best.distance ?? Infinity) ? current : best;
          }, null);
          const coords = shortest?.geometry?.coordinates;
          if (!Array.isArray(coords) || coords.length < 2) continue;
          return coords.map((coord) => [coord[1], coord[0]]);
        } catch {
          // Try next routing provider.
        }
      }

      return allowDirectFallback ? [[startLat, startLng], [endLat, endLng]] : [];
    };

    let cancelled = false;

    const loadRoutes = async () => {
      const routeEntries = await Promise.all(activeAlerts.map(async (alert) => {
        const core = getAlertCoreFields(alert);
        const assignedRef = getAssignedAmbulanceRef(alert);
        const ambulance = assignedRef ? trackingAmbulances.find((item) => item.id === assignedRef || item.label === assignedRef) : null;
        if (!ambulance || ambulance.lat == null || ambulance.lng == null) return null;

        const status = normalizeStatus(readField(alert, ["status", "accidentStatus"], "PENDING"));
        const targetLatLng = status === "PICKED_UP" ? hospitalLatLng : core.latLng;
        if (!targetLatLng) return null;

        const routeKey = [
          assignedRef || ambulance.id,
          ambulance.lat.toFixed(4),
          ambulance.lng.toFixed(4),
          targetLatLng[0].toFixed(4),
          targetLatLng[1].toFixed(4),
          status
        ].join("|");

        const cachedRoute = routeCacheRef.current.get(routeKey);
        if (cachedRoute?.length >= 2) {
          return [alert.id, cachedRoute];
        }

        const route = await getRoute(ambulance.lat, ambulance.lng, targetLatLng[0], targetLatLng[1]);
        if (route.length >= 2) {
          routeCacheRef.current.set(routeKey, route);
          return [alert.id, route];
        }

        return null;
      }));

      const nextRoutes = Object.fromEntries(routeEntries.filter(Boolean));

      if (!cancelled) setRoutes(nextRoutes);
    };

    loadRoutes();

    return () => {
      cancelled = true;
    };
  }, [activeAlerts, hospitalLatLng, trackingAmbulances]);

  return (
    <div style={styles.page}>
      <style>
        {`@keyframes emergencyBlink {
          0%, 100% { background: #b91c1c; box-shadow: 0 0 0 0 rgba(220, 38, 38, 0.55); }
          50% { background: #ef4444; box-shadow: 0 0 0 8px rgba(239, 68, 68, 0.18); }
        }`}
      </style>
      <header style={styles.header}>
        <div style={styles.headerBar}>
          <h1 style={styles.title}>Hospital Emergency Command Dashboard</h1>
          <a
            href={ambulanceDashboardUrl}
            style={{
              ...styles.headerLink,
              ...(hasEmergencyAmbulanceActivity ? styles.headerLinkEmergency : null)
            }}
          >
            Upcoming Ambulance Dashboard
          </a>
        </div>
      </header>

      {syncIssues.length > 0 && (
        <div style={styles.warningBanner}>
          Live sync issue for: {syncIssues.join(", ")}. This dashboard may be showing stale data until Firebase reconnects.
        </div>
      )}

      {resourceAccessMessage && <div style={styles.infoBanner}>{resourceAccessMessage}</div>}

      <section style={styles.section}>
        <h2 style={styles.sectionTitle}>
          <img src={crashIcon} alt="Crash" style={styles.titleIcon} />
            Emergency Alerts Interface
        </h2>
        <div style={styles.alertGrid}>
          {activeAlerts.length === 0 && <div style={styles.empty}>No active accident alerts.</div>}
          {activeAlerts.map((alert) => {
            const core = getAlertCoreFields(alert);
            return (
              <div
                key={alert.id}
                style={{
                  ...styles.alertCard,
                  borderColor: selectedAlert?.id === alert.id ? "#0f766e" : "#d1d5db",
                  boxShadow: selectedAlert?.id === alert.id ? "0 0 0 2px rgba(15, 118, 110, 0.12)" : "none"
                }}
              >
                <div style={styles.cardTitle}>{core.patientName}</div>
                <div style={styles.cardLine}>Blood Group: {core.bloodGroup}</div>
                <div style={styles.cardLine}>Accident Status: {core.status}</div>
                <div style={styles.cardLine}>Assigned Ambulance: {core.assignedAmbulanceRef}</div>
                <div style={styles.cardActions}>
                  <button type="button" style={styles.selectButton} onClick={() => setSelectedAlertId(alert.id)}>
                    View
                  </button>
                  <button type="button" style={styles.locateButton} onClick={() => onLocateAccident(alert)}>
                    Locate
                  </button>
                  <button type="button" style={styles.deleteButton} onClick={() => onDeleteAlert(alert.id)}>
                    Delete
                  </button>
                </div>
              </div>
            );
          })}
        </div>
        {locateMessage && <div style={styles.inlineMessage}>{locateMessage}</div>}
        {deleteMessage && <div style={styles.inlineMessage}>{deleteMessage}</div>}
      </section>

      <section
        style={{
          ...styles.twoColumn,
          gridTemplateColumns: isNarrowScreen ? "1fr" : styles.twoColumn.gridTemplateColumns
        }}
      >
        <div style={styles.section}>
          <h2 style={styles.sectionTitle}>
            <img src={ambulanceIcon} alt="Ambulance" style={styles.titleIcon} />
            Live Ambulance Tracking Interface
          </h2>
          <TrackingMap
            accidents={activeAlerts}
            ambulances={ambulances}
            routes={routes}
            hospital={{ lat: hospitalLatLng[0], lng: hospitalLatLng[1], name: hospitalDisplayName }}
            hospitals={mapHospitals}
            followAmbulanceRef={assignedAmbulanceId}
            focusRequest={mapFocusRequest}
            getAccidentLocation={getAccidentLocation}
            getAmbulanceLabel={getAmbulanceLabel}
            getAmbulanceLocation={getAmbulanceLocation}
            readField={readField}
            height={340}
          />
          <div style={styles.kpiRow}>
            <div style={styles.kpiCard}>ETA: {estimateEtaMinutes(distanceKm, ambulanceSpeed)}</div>
            <div style={styles.kpiCard}>Distance: {formatDistance(distanceKm)}</div>
            <button type="button" style={styles.locateButton} onClick={onLocateSelectedAccidentInMap}>
              Locate Accident Spot
            </button>
          </div>
        </div>

        <aside style={styles.section}>
          <h2 style={styles.sectionTitle}>Patient Medical Information Panel</h2>
          {!selectedAlert && <div style={styles.empty}>Select an active alert to view medical info.</div>}
          {selectedAlert && (
            <div style={styles.infoPanel}>
              <div style={styles.infoItem}>
                <strong>Patient:</strong> {selectedCore?.patientName || "Unknown"}
              </div>
              <div style={styles.infoItem}>
                <strong>Blood Group:</strong> {selectedCore?.bloodGroup || "UNKNOWN"}
              </div>
              <div style={styles.infoItem}>
                <strong>Health Issues:</strong>{" "}
                {readField(
                  selectedAlert,
                  ["healthissues", "healthIssues", "medicalConditions", "conditions", "medical_history"],
                  "No health issues listed"
                )}
              </div>
              <div style={styles.infoItem}>
                <strong>Emergency Contact:</strong>{" "}
                {getEmergencyContactDetails(selectedAlert)}
              </div>
              <div style={styles.infoItem}>
                <strong>Insurance Provider:</strong>{" "}
                {selectedInsurance?.provider || "Not available"}
              </div>
              <div style={styles.infoItem}>
                <strong>Policy Number:</strong>{" "}
                {selectedInsurance?.policyNumber || "Not available"}
              </div>
              <div style={styles.infoItem}>
                <strong>Member ID:</strong>{" "}
                {selectedInsurance?.memberId || "Not available"}
              </div>
              <div style={styles.infoItem}>
                <strong>Plan / Coverage:</strong>{" "}
                {selectedInsurance?.planName || selectedInsurance?.coverageStatus || "Not available"}
              </div>
              <div style={styles.infoItem}>
                <strong>Accident Location:</strong> {selectedCore?.locationText || "Unknown"}
              </div>
            </div>
          )}
        </aside>
      </section>

      <section
        style={{
          ...styles.twoColumn,
          gridTemplateColumns: isNarrowScreen ? "1fr" : styles.twoColumn.gridTemplateColumns
        }}
      >
        <div style={styles.section}>
          <h2 style={styles.sectionTitle}>
            <img src={hospitalIcon} alt="Hospital" style={styles.titleIcon} />
            Emergency Room Preparation Panel
          </h2>
          <div style={styles.listWrap}>
            {incomingCases.length === 0 && <div style={styles.empty}>No incoming cases.</div>}
            {incomingCases.map((item) => (
              <div key={item.id} style={styles.listItem}>
                <div>
                  <strong>{readField(item, ["patientName", "userName", "victimName", "name"], "Unknown")}</strong>
                </div>
                <div>Trauma Level: {readField(item, ["traumaLevel", "priority", "severity"], "UNSPECIFIED")}</div>
                <div>
                  Blood Group Required:{" "}
                  {String(readField(item, ["bloodGroup", "blood_group", "bloodType"], "UNKNOWN")).toUpperCase()}
                </div>
                <div>
                  Health Issues:{" "}
                  {readField(
                    item,
                    ["healthissues", "healthIssues", "medicalConditions", "conditions", "medical_history"],
                    "No health issues listed"
                  )}
                </div>
                <div>Doctor Assigned: {readField(item, ["doctorAssigned", "assignedDoctor"], "Unassigned")}</div>
                <div>
                  Ambulance Arrival Status:{" "}
                  {normalizeStatus(readField(item, ["ambulanceArrivalStatus", "hospitalStatus", "status"], "PENDING"))}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div style={styles.section}>
          <h2 style={styles.sectionTitle}>
            <img src={hospitalIcon} alt="Hospital" style={styles.titleIcon} />
            Hospital Resources Dashboard
          </h2>
          <div style={styles.resourceGrid}>
            <div style={styles.resourceCard}>
              <div style={styles.resourceLabel}>Available Beds</div>
              <div style={styles.resourceValue}>{availableBeds}</div>
            </div>
            <div style={styles.resourceCard}>
              <div style={styles.resourceLabel}>ICU Beds</div>
              <div style={styles.resourceValue}>{icuBeds}</div>
            </div>
            <div style={styles.resourceCard}>
              <div style={styles.resourceLabel}>Qualified Doctors</div>
              <div style={styles.resourceValue}>{qualifiedDoctors.length}</div>
            </div>
            <div style={styles.resourceCard}>
              <div style={styles.resourceLabel}>Blood Groups Available</div>
              <div style={styles.resourceValue}>{bloodGroups.length}</div>
            </div>
            <div style={styles.resourceCard}>
              <div style={styles.resourceLabel}>Ambulances Available</div>
              <div style={styles.resourceValue}>{availableAmbulances}</div>
            </div>
          </div>
          <div style={styles.capabilityGrid}>
            <div style={styles.capabilityCard}>
              <div style={styles.capabilityTitle}>Emergency Ready</div>
              <div style={styles.capabilityValue}>{emergencyReady ? "Yes" : "No"}</div>
            </div>
            <div style={styles.capabilityCard}>
              <div style={styles.capabilityTitle}>Specialists</div>
              <div style={styles.capabilityValue}>{specialists.length ? specialists.join(", ") : "None listed"}</div>
            </div>
            <div style={styles.capabilityCard}>
              <div style={styles.capabilityTitle}>Doctors</div>
              <div style={styles.capabilityValue}>{qualifiedDoctors.length ? qualifiedDoctors.join(", ") : "None listed"}</div>
            </div>
            <div style={styles.capabilityCard}>
              <div style={styles.capabilityTitle}>Blood Bank</div>
              <div style={styles.capabilityValue}>{bloodGroups.length ? bloodGroups.join(", ") : "None listed"}</div>
            </div>
          </div>
        </div>
      </section>

      <section style={styles.section}>
        <h2 style={styles.sectionTitle}>System Lock Status</h2>
          <div style={styles.listWrap}>
            {systemLocks.length === 0 && <div style={styles.empty}>No system lock records.</div>}
            {systemLocks.slice(0, 8).map((item) => (
              <div key={item.id} style={styles.listItem}>
                <div>
                  <strong>{readField(item, ["signalId", "lockId", "name"], item.id)}</strong>
                </div>
                <div>Status: {normalizeStatus(readField(item, ["status", "lockStatus"], "UNKNOWN"))}</div>
                <div>Ambulance: {readField(item, ["ambulanceId"], "Not linked")}</div>
              </div>
            ))}
          </div>
      </section>

      <section style={styles.section}>
        <h2 style={styles.sectionTitle}>Case History Page</h2>
        <div style={styles.tableWrap}>
          <table style={styles.table}>
            <thead>
              <tr>
                <th style={styles.th}>Date</th>
                <th style={styles.th}>Patient</th>
                <th style={styles.th}>Status</th>
                <th style={styles.th}>Outcome</th>
              </tr>
            </thead>
            <tbody>
              {caseHistory.length === 0 && (
                <tr>
                  <td colSpan={4} style={styles.td}>
                    No previous closed accident cases yet.
                  </td>
                </tr>
              )}
              {caseHistory.map((caseItem) => {
                const dateMs = toDateMs(readField(caseItem, ["updatedAt", "timestamp", "createdAt", "reportedAt"], 0));
                return (
                  <tr key={caseItem.id}>
                    <td style={styles.td}>{dateMs ? new Date(dateMs).toLocaleString() : "Unknown"}</td>
                    <td style={styles.td}>
                      {readField(caseItem, ["patientName", "userName", "victimName", "name"], "Unknown")}
                    </td>
                    <td style={styles.td}>{normalizeStatus(readField(caseItem, ["accidentStatus", "status"], "UNKNOWN"))}</td>
                    <td style={styles.td}>{readField(caseItem, ["outcome", "hospitalStatus"], "Not provided")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <button type="button" style={styles.resourceShortcutButton} onClick={openResourceManagement}>
        {isResourceManagementOpen ? "Close Hospital Resource Management" : "Open Hospital Resource Management"}
      </button>

      {isResourceManagementOpen && (
      <section id="hospital-resource-management" style={styles.section}>
        <h2 style={styles.sectionTitle}>Hospital Resource Management</h2>
        <div
          style={{
            ...styles.adminGrid,
            gridTemplateColumns: isNarrowScreen ? "1fr" : styles.adminGrid.gridTemplateColumns
          }}
        >
          <label style={styles.label}>
            Hospital Name
            <input
              style={isEditingHospitalForm ? styles.input : styles.inputDisabled}
              value={hospitalForm.name}
              disabled={!isEditingHospitalForm}
              readOnly={!isEditingHospitalForm}
              onChange={(e) => updateHospitalFormField("name", e.target.value)}
              placeholder="City General Hospital"
            />
          </label>
          <label style={styles.label}>
            Latitude
            <input
              style={isEditingHospitalForm ? styles.input : styles.inputDisabled}
              value={hospitalForm.lat}
              disabled={!isEditingHospitalForm}
              readOnly={!isEditingHospitalForm}
              onChange={(e) => updateHospitalFormField("lat", e.target.value)}
              placeholder="12.9716"
            />
          </label>
          <label style={styles.label}>
            Longitude
            <input
              style={isEditingHospitalForm ? styles.input : styles.inputDisabled}
              value={hospitalForm.lng}
              disabled={!isEditingHospitalForm}
              readOnly={!isEditingHospitalForm}
              onChange={(e) => updateHospitalFormField("lng", e.target.value)}
              placeholder="77.5946"
            />
          </label>
          <label style={styles.label}>
            Available Beds
            <input
              style={isEditingHospitalForm ? styles.input : styles.inputDisabled}
              type="number"
              min="0"
              value={hospitalForm.availableBeds}
              disabled={!isEditingHospitalForm}
              readOnly={!isEditingHospitalForm}
              onChange={(e) => updateHospitalFormField("availableBeds", e.target.value)}
              placeholder="25"
            />
          </label>
          <label style={styles.label}>
            ICU Beds
            <input
              style={isEditingHospitalForm ? styles.input : styles.inputDisabled}
              type="number"
              min="0"
              value={hospitalForm.icuBeds}
              disabled={!isEditingHospitalForm}
              readOnly={!isEditingHospitalForm}
              onChange={(e) => updateHospitalFormField("icuBeds", e.target.value)}
              placeholder="8"
            />
          </label>
          <label style={isEditingHospitalForm ? styles.checkboxLabel : styles.checkboxLabelDisabled}>
            <input
              type="checkbox"
              checked={hospitalForm.emergencyReady}
              disabled={!isEditingHospitalForm}
              onChange={(e) => updateHospitalFormField("emergencyReady", e.target.checked)}
            />
            Emergency Ready
          </label>
          <label style={{ ...styles.label, gridColumn: "1 / -1" }}>
            Blood Bank Groups
            <textarea
              style={isEditingHospitalForm ? styles.textarea : styles.textareaDisabled}
              value={hospitalForm.bloodGroups}
              disabled={!isEditingHospitalForm}
              readOnly={!isEditingHospitalForm}
              onChange={(e) => updateHospitalFormField("bloodGroups", e.target.value)}
              placeholder="A+, A-, B+, O+, AB+"
            />
          </label>
          <label style={{ ...styles.label, gridColumn: "1 / -1" }}>
            Specialists
            <textarea
              style={isEditingHospitalForm ? styles.textarea : styles.textareaDisabled}
              value={hospitalForm.specialists}
              disabled={!isEditingHospitalForm}
              readOnly={!isEditingHospitalForm}
              onChange={(e) => updateHospitalFormField("specialists", e.target.value)}
              placeholder="Cardiology, Neurology, Orthopedics"
            />
          </label>
          <label style={{ ...styles.label, gridColumn: "1 / -1" }}>
            Qualified Doctors
            <textarea
              style={isEditingHospitalForm ? styles.textarea : styles.textareaDisabled}
              value={hospitalForm.qualifiedDoctors}
              disabled={!isEditingHospitalForm}
              readOnly={!isEditingHospitalForm}
              onChange={(e) => updateHospitalFormField("qualifiedDoctors", e.target.value)}
              placeholder="Dr. Asha, Dr. Kumar"
            />
          </label>
          <label style={{ ...styles.label, gridColumn: "1 / -1" }}>
            Additional Capability Details
            <textarea
              style={isEditingHospitalForm ? styles.textareaLarge : styles.textareaDisabled}
              value={hospitalForm.capabilityDetails}
              disabled={!isEditingHospitalForm}
              readOnly={!isEditingHospitalForm}
              onChange={(e) => updateHospitalFormField("capabilityDetails", e.target.value)}
              placeholder="Ventilator support, trauma team availability, emergency OT readiness..."
            />
          </label>
        </div>
        <div style={styles.adminActions}>
          {!isEditingHospitalForm && (
            <button style={styles.editButton} type="button" onClick={startEditingHospitalForm}>
              Edit
            </button>
          )}
          {isEditingHospitalForm && (
            <button style={styles.cancelButton} type="button" onClick={cancelEditingHospitalForm} disabled={isSaving}>
              Cancel
            </button>
          )}
          <button
            style={styles.saveButton}
            type="button"
            onClick={() => void persistHospitalResources()}
            disabled={!isEditingHospitalForm || isSaving || !hospitalFormValidation.isValid}
          >
            {isSaving ? "Saving..." : "Save Now"}
          </button>
          <button style={styles.resetPinButton} type="button" onClick={lockResourceManagement} disabled={isSaving}>
            Lock Panel
          </button>
          <span>
            {saveMessage ||
              (isEditingHospitalForm
                ? "Changes stay local until you press Save Now."
                : "Click Edit to update hospital resources for the current unlocked session.")}
          </span>
        </div>
        {isEditingHospitalForm && !hospitalFormValidation.isValid && (
          <div style={styles.inlineMessage}>{hospitalFormValidation.errors[0]}</div>
        )}
        <div style={styles.syncMeta}>
          <div>Firestore document: hospitals/{HOSPITAL_DOC_ID}</div>
          <div>Last synced: {formatTimestamp(readField(hospitalProfile, ["lastUpdatedAt", "updatedAt"], null))}</div>
        </div>
      </section>
      )}
    </div>
  );
}

const styles = {
  page: {
    minHeight: "100vh",
    background: "linear-gradient(140deg, #f8fafc, #f0fdfa)",
    color: "#0f172a",
    padding: "20px 22px",
    fontFamily: "Segoe UI, Arial, sans-serif"
  },
  header: {
    marginBottom: 16
  },
  headerBar: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
    flexWrap: "wrap"
  },
  title: {
    margin: 0,
    fontSize: 28
  },
  headerLink: {
    background: "#0f172a",
    color: "#ffffff",
    textDecoration: "none",
    borderRadius: 8,
    padding: "10px 12px",
    fontWeight: 600,
    transition: "background 0.2s ease, box-shadow 0.2s ease, transform 0.2s ease"
  },
  headerLinkEmergency: {
    background: "#b91c1c",
    animation: "emergencyBlink 1s ease-in-out infinite",
    boxShadow: "0 0 0 0 rgba(220, 38, 38, 0.55)",
    transform: "translateZ(0)"
  },
  warningBanner: {
    marginBottom: 14,
    border: "1px solid #f59e0b",
    background: "#fffbeb",
    color: "#92400e",
    borderRadius: 12,
    padding: "12px 14px",
    lineHeight: 1.5
  },
  infoBanner: {
    marginBottom: 14,
    border: "1px solid #93c5fd",
    background: "#eff6ff",
    color: "#1d4ed8",
    borderRadius: 12,
    padding: "12px 14px",
    lineHeight: 1.5
  },
  section: {
    background: "#ffffff",
    border: "1px solid #d1d5db",
    borderRadius: 12,
    padding: 14,
    marginBottom: 14
  },
  sectionTitle: {
    margin: "0 0 10px 0",
    fontSize: 18,
    display: "flex",
    alignItems: "center",
    gap: 8
  },
  titleIcon: {
    width: 24,
    height: 24,
    objectFit: "contain"
  },
  alertGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))",
    gap: 10
  },
  alertCard: {
    border: "1px solid #d1d5db",
    borderRadius: 10,
    padding: 10,
    textAlign: "left",
    background: "#f8fafc",
    cursor: "pointer"
  },
  cardTitle: {
    fontWeight: 700,
    marginBottom: 8
  },
  cardLine: {
    fontSize: 13,
    marginBottom: 4
  },
  cardActions: {
    display: "flex",
    gap: 8,
    marginTop: 8
  },
  selectButton: {
    border: "1px solid #0f766e",
    borderRadius: 6,
    background: "#ffffff",
    color: "#0f766e",
    padding: "6px 10px",
    cursor: "pointer"
  },
  deleteButton: {
    border: "1px solid #dc2626",
    borderRadius: 6,
    background: "#ffffff",
    color: "#dc2626",
    padding: "6px 10px",
    cursor: "pointer"
  },
  locateButton: {
    border: "1px solid #1d4ed8",
    borderRadius: 6,
    background: "#ffffff",
    color: "#1d4ed8",
    padding: "6px 10px",
    cursor: "pointer"
  },
  twoColumn: {
    display: "grid",
    gridTemplateColumns: "2fr 1fr",
    gap: 14
  },
  mapWrap: {
    height: 340,
    borderRadius: 10,
    overflow: "hidden",
    border: "1px solid #d1d5db"
  },
  map: {
    height: "100%",
    width: "100%"
  },
  kpiRow: {
    display: "flex",
    gap: 10,
    marginTop: 10
  },
  kpiCard: {
    padding: "10px 12px",
    border: "1px solid #d1d5db",
    borderRadius: 10,
    background: "#ecfeff",
    fontWeight: 600
  },
  infoPanel: {
    border: "1px solid #d1d5db",
    borderRadius: 10,
    padding: 10,
    background: "#f8fafc"
  },
  infoItem: {
    marginBottom: 8,
    fontSize: 14
  },
  listWrap: {
    display: "grid",
    gap: 8
  },
  listItem: {
    border: "1px solid #d1d5db",
    borderRadius: 10,
    padding: 10,
    background: "#f8fafc",
    fontSize: 14
  },
  resourceGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
    gap: 10
  },
  resourceCard: {
    background: "#ecfeff",
    border: "1px solid #a5f3fc",
    borderRadius: 10,
    padding: 12
  },
  resourceLabel: {
    fontSize: 12,
    color: "#0f766e"
  },
  resourceValue: {
    fontSize: 28,
    fontWeight: 700
  },
  capabilityGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
    gap: 10,
    marginTop: 12
  },
  capabilityCard: {
    border: "1px solid #d1d5db",
    borderRadius: 10,
    padding: 12,
    background: "#f8fafc"
  },
  capabilityTitle: {
    fontSize: 12,
    color: "#475569",
    marginBottom: 6
  },
  capabilityValue: {
    fontSize: 14,
    fontWeight: 600
  },
  tableWrap: {
    overflowX: "auto"
  },
  resourceShortcutButton: {
    position: "fixed",
    right: 24,
    bottom: 24,
    zIndex: 1000,
    background: "#0f766e",
    color: "#ffffff",
    border: "none",
    fontWeight: 700,
    borderRadius: 999,
    padding: "12px 18px",
    boxShadow: "0 8px 20px rgba(15, 118, 110, 0.18)",
    cursor: "pointer"
  },
  table: {
    width: "100%",
    borderCollapse: "collapse"
  },
  th: {
    textAlign: "left",
    borderBottom: "1px solid #d1d5db",
    padding: "8px 6px",
    fontSize: 13
  },
  td: {
    borderBottom: "1px solid #e5e7eb",
    padding: "8px 6px",
    fontSize: 13
  },
  adminGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: 10
  },
  label: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    fontSize: 13
  },
  checkboxLabel: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    fontSize: 13,
    border: "1px solid #d1d5db",
    borderRadius: 8,
    padding: "10px 12px",
    alignSelf: "end",
    minHeight: 40
  },
  input: {
    border: "1px solid #d1d5db",
    borderRadius: 8,
    padding: "8px 10px"
  },
  inputDisabled: {
    border: "1px solid #d1d5db",
    borderRadius: 8,
    padding: "8px 10px",
    background: "#f8fafc",
    color: "#475569",
    cursor: "not-allowed"
  },
  textarea: {
    border: "1px solid #d1d5db",
    borderRadius: 8,
    padding: "8px 10px",
    minHeight: 70,
    resize: "vertical"
  },
  textareaLarge: {
    border: "1px solid #d1d5db",
    borderRadius: 8,
    padding: "8px 10px",
    minHeight: 96,
    resize: "vertical"
  },
  textareaDisabled: {
    border: "1px solid #d1d5db",
    borderRadius: 8,
    padding: "8px 10px",
    minHeight: 70,
    resize: "vertical",
    background: "#f8fafc",
    color: "#475569",
    cursor: "not-allowed"
  },
  checkboxLabelDisabled: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    fontSize: 13,
    border: "1px solid #d1d5db",
    borderRadius: 8,
    padding: "10px 12px",
    alignSelf: "end",
    minHeight: 40,
    background: "#f8fafc",
    color: "#475569"
  },
  adminActions: {
    marginTop: 10,
    display: "flex",
    alignItems: "center",
    gap: 10,
    flexWrap: "wrap"
  },
  saveButton: {
    border: "none",
    borderRadius: 8,
    padding: "10px 14px",
    background: "#0f766e",
    color: "#ffffff",
    cursor: "pointer"
  },
  resetPinButton: {
    border: "1px solid #0f766e",
    borderRadius: 8,
    padding: "10px 14px",
    background: "#ffffff",
    color: "#0f766e",
    fontWeight: 700,
    cursor: "pointer"
  },
  editButton: {
    border: "none",
    borderRadius: 8,
    padding: "10px 14px",
    background: "#1d4ed8",
    color: "#ffffff",
    cursor: "pointer"
  },
  cancelButton: {
    border: "1px solid #94a3b8",
    borderRadius: 8,
    padding: "10px 14px",
    background: "#ffffff",
    color: "#334155",
    cursor: "pointer"
  },
  syncMeta: {
    marginTop: 10,
    display: "grid",
    gap: 4,
    fontSize: 13,
    color: "#475569"
  },
  empty: {
    border: "1px dashed #94a3b8",
    borderRadius: 8,
    padding: 12,
    color: "#475569"
  },
  inlineMessage: {
    marginTop: 10,
    fontSize: 13,
    color: "#991b1b"
  }
};

