import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { collection, doc, onSnapshot } from "firebase/firestore";
import HospitalDashboard from "./HospitalDashboard";
import { db } from "./firebase";

const DEFAULT_CENTER = [18.531, 73.856];
const CLOSED_STATES = new Set(["RESOLVED", "CLOSED", "COMPLETED", "DISCHARGED", "CANCELLED"]);
const HOSPITAL_DOC_ID = "hospital1";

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

const ensureList = (value) => {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (typeof value === "string") {
    return value
      .split(/[\n,]/g)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
};

const formatHospitalList = (value) => {
  const items = ensureList(value);
  return items.length ? items.join(", ") : "Not listed";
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
  const lat = Number(readField(source, ["lat", "latitude", "_lat", "locationLat", "accidentLat"], Number.NaN));
  const lng = Number(
    readField(source, ["lng", "lon", "long", "longitude", "_long", "locationLng", "accidentLng"], Number.NaN)
  );
  return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
};

const getAccidentLocation = (accident) =>
  asLatLng(accident?.accidentLocation) ||
  asLatLng(accident?.location) ||
  asLatLng(accident?.coordinates) ||
  asLatLng(accident?.geoPoint) ||
  asLatLng(accident);

const getHospitalLocation = (profile) =>
  asLatLng({
    lat: readField(profile, ["hospitalLat", "hospitalLatitude", "lat", "latitude"], Number.NaN),
    lng: readField(profile, ["hospitalLng", "hospitalLongitude", "hospitalLong", "lng", "longitude"], Number.NaN)
  }) ||
  asLatLng(profile?.hospitalLocation) ||
  asLatLng(profile) ||
  DEFAULT_CENTER;

const getVictimName = (accident) =>
  String(
    readField(
      accident,
      ["userName", "username", "user_name", "victimName", "victim_name", "name", "victim", "patientName"],
      "Unknown Victim"
    )
  );

const getAmbulanceLabel = (ambulance) =>
  String(
    readField(ambulance, ["ambulanceId", "vehicleNo", "vehicleNumber", "registrationNumber", "name", "id"], "Ambulance")
  );

const getAssignedAmbulanceId = (accident) =>
  String(readField(accident, ["assignedAmbulanceId", "ambulanceId", "assignedAmbulance", "assignedAmbulanceNo"], "")).trim();

const getAmbulanceLocation = (ambulance) =>
  asLatLng(ambulance?.currentLocation) ||
  asLatLng(ambulance?.location) ||
  asLatLng(ambulance?.coordinates) ||
  asLatLng(ambulance?.position) ||
  asLatLng(ambulance);

const getMedicalHistory = (accident) =>
  String(
    readField(
      accident,
      ["healthissues", "healthIssues", "medicalConditions", "conditions", "medical_history", "medicalHistory"],
      readNestedField(accident, ["patientDetails", "medicalHistory"], readNestedField(accident, ["medicalInfo", "medicalHistory"], ""))
    ) || "No medical history listed"
  ).trim() || "No medical history listed";

const getInsuranceInfo = (accident) => {
  const nestedInsurance =
    readField(accident, ["insuranceInfo", "insuranceDetails", "insurance"], null) ||
    readNestedField(accident, ["patientDetails", "insurance"], null) ||
    readNestedField(accident, ["medicalInfo", "insurance"], null);

  return {
    provider: String(
      readField(
        nestedInsurance,
        ["provider", "company", "insuranceProvider", "insuranceCompany", "insurer", "name"],
        readField(accident, ["insuranceProvider", "insuranceCompany", "insurer"], "")
      )
    ).trim(),
    policyNumber: String(
      readField(
        nestedInsurance,
        ["policyNumber", "policyNo", "policyId", "insuranceId"],
        readField(accident, ["policyNumber", "policyNo", "insuranceId"], "")
      )
    ).trim(),
    memberId: String(
      readField(
        nestedInsurance,
        ["memberId", "memberID", "subscriberId", "subscriberID", "cardNumber", "insuranceMemberId"],
        readField(accident, ["memberId", "subscriberId", "cardNumber", "insuranceMemberId"], "")
      )
    ).trim(),
    planName: String(
      readField(
        nestedInsurance,
        ["planName", "plan", "coveragePlan", "policyType", "insurancePlan"],
        readField(accident, ["planName", "coveragePlan", "policyType", "insurancePlan"], "")
      )
    ).trim(),
    coverageStatus: String(
      readField(
        nestedInsurance,
        ["status", "coverageStatus", "verificationStatus", "insuranceStatus"],
        readField(accident, ["insuranceStatus", "coverageStatus", "verificationStatus"], "")
      )
    ).trim()
  };
};

const getFamilyContacts = (accident) => {
  const nestedContacts =
    readField(accident, ["familyContacts", "emergencyContacts", "contacts", "family"], null) ||
    readNestedField(accident, ["patientDetails", "familyContacts"], null) ||
    readNestedField(accident, ["medicalInfo", "familyContacts"], null);

  if (Array.isArray(nestedContacts)) {
    return nestedContacts
      .map((contact) => {
        if (typeof contact === "string") return contact.trim();
        const name = String(readField(contact, ["name", "fullName"], "")).trim();
        const relation = String(readField(contact, ["relation", "relationship"], "")).trim();
        const phone = String(readField(contact, ["phone", "mobile", "contact", "number"], "")).trim();
        return [name, relation, phone].filter(Boolean).join(" - ");
      })
      .filter(Boolean);
  }

  const fallback = [
    readField(accident, ["emergencyContactName", "guardianName", "familyMemberName"], ""),
    readField(accident, ["emergencyContactRelation", "guardianRelation", "familyRelation"], ""),
    readField(accident, ["emergencyContact", "contact", "guardianContact", "familyContact"], "")
  ]
    .map((item) => String(item || "").trim())
    .filter(Boolean)
    .join(" - ");

  return fallback ? [fallback] : [];
};

const getDistanceMeters = (a, b) => {
  if (!a || !b) return null;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const earthRadiusM = 6371000;
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const q =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * earthRadiusM * Math.atan2(Math.sqrt(q), Math.sqrt(1 - q));
};

const formatDistance = (meters) => {
  if (meters == null) return "N/A";
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
};

const useIsNarrowScreen = (breakpoint = 960) => {
  const [isNarrowScreen, setIsNarrowScreen] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.innerWidth < breakpoint;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;

    const mediaQuery = window.matchMedia(`(max-width: ${breakpoint - 1}px)`);
    const onChange = (event) => setIsNarrowScreen(event.matches);

    setIsNarrowScreen(mediaQuery.matches);
    mediaQuery.addEventListener("change", onChange);
    return () => mediaQuery.removeEventListener("change", onChange);
  }, [breakpoint]);

  return isNarrowScreen;
};

function AmbulanceDashboard() {
  const [accidents, setAccidents] = useState([]);
  const [ambulances, setAmbulances] = useState([]);
  const [hospitalProfile, setHospitalProfile] = useState({});
  const [trafficCommands, setTrafficCommands] = useState([]);
  const [systemLocks, setSystemLocks] = useState([]);
  const [selectedIncidentId, setSelectedIncidentId] = useState("");
  const [syncIssues, setSyncIssues] = useState([]);
  const isNarrowScreen = useIsNarrowScreen();
  const deferredAccidents = useDeferredValue(accidents);
  const deferredAmbulances = useDeferredValue(ambulances);
  const deferredTrafficCommands = useDeferredValue(trafficCommands);
  const deferredSystemLocks = useDeferredValue(systemLocks);

  useEffect(() => {
    const clearSyncIssue = (key) => {
      setSyncIssues((current) => current.filter((item) => item !== key));
    };

    const addSyncIssue = (key) => {
      setSyncIssues((current) => (current.includes(key) ? current : [...current, key]));
    };

    const unsubAccidents = onSnapshot(
      collection(db, "accidents"),
      (snap) => {
        clearSyncIssue("accidents");
        setAccidents(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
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
    const unsubHospital = onSnapshot(
      doc(db, "hospitals", HOSPITAL_DOC_ID),
      (snap) => {
        clearSyncIssue("hospital profile");
        setHospitalProfile(snap.exists() ? snap.data() : {});
      },
      () => addSyncIssue("hospital profile")
    );
    const unsubTraffic = onSnapshot(
      collection(db, "traffic_commands"),
      (snap) => {
        clearSyncIssue("traffic commands");
        setTrafficCommands(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      },
      () => addSyncIssue("traffic commands")
    );
    const unsubLocks = onSnapshot(
      collection(db, "system_locks"),
      (snap) => {
        clearSyncIssue("system locks");
        setSystemLocks(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      },
      () => addSyncIssue("system locks")
    );

    return () => {
      unsubAccidents();
      unsubAmbulances();
      unsubHospital();
      unsubTraffic();
      unsubLocks();
    };
  }, []);

  const hospitalDashboardUrl = process.env.REACT_APP_HOSPITAL_DASHBOARD_URL || "/hospital-dashboard";
  const hospitalLatLng = useMemo(() => getHospitalLocation(hospitalProfile), [hospitalProfile]);
  const hospitalName = String(readField(hospitalProfile, ["name", "hospitalName"], "Hospital")).trim() || "Hospital";
  const hospitalBloodGroups = useMemo(
    () => ensureList(readField(hospitalProfile, ["bloodGroups", "bloodBank"], [])),
    [hospitalProfile]
  );
  const hospitalSpecialists = useMemo(() => ensureList(readField(hospitalProfile, ["specialists"], [])), [hospitalProfile]);
  const hospitalDoctors = useMemo(
    () => ensureList(readField(hospitalProfile, ["qualifiedDoctors", "doctors"], [])),
    [hospitalProfile]
  );
  const hospitalAvailableBeds = Number(readField(hospitalProfile, ["availableBeds"], 0) || 0);
  const hospitalIcuBeds = Number(readField(hospitalProfile, ["icuBeds"], 0) || 0);
  const hospitalEmergencyReady = Boolean(readField(hospitalProfile, ["emergencyReady"], false));
  const hospitalCapabilityDetails = String(readField(hospitalProfile, ["capabilityDetails"], "")).trim();
  const hospitalLastUpdated = toDateMs(readField(hospitalProfile, ["lastUpdatedAt", "updatedAt"], 0));
  const activeIncidents = useMemo(() => {
    const list = deferredAccidents.filter((acc) => {
      const accidentStatus = normalizeStatus(readField(acc, ["accidentStatus", "status"], "PENDING"));
      const hospitalStatus = normalizeStatus(readField(acc, ["hospitalStatus"], ""));
      return !CLOSED_STATES.has(accidentStatus) && !CLOSED_STATES.has(hospitalStatus);
    });
    return [...list].sort((a, b) => {
      const aTs = toDateMs(readField(a, ["updatedAt", "timestamp", "createdAt", "reportedAt"], 0));
      const bTs = toDateMs(readField(b, ["updatedAt", "timestamp", "createdAt", "reportedAt"], 0));
      return bTs - aTs;
    });
  }, [deferredAccidents]);

  const trackingAmbulances = useMemo(
    () =>
      deferredAmbulances.map((amb) => {
        const latLng = getAmbulanceLocation(amb);
        return {
          ...amb,
          lat: latLng ? latLng[0] : null,
          lng: latLng ? latLng[1] : null,
          label: getAmbulanceLabel(amb),
          liveStatus: normalizeStatus(readField(amb, ["status"], "UNKNOWN")) || "UNKNOWN"
        };
      }),
    [deferredAmbulances]
  );

  useEffect(() => {
    if (!activeIncidents.length) {
      setSelectedIncidentId("");
      return;
    }
    if (!selectedIncidentId || !activeIncidents.some((incident) => incident.id === selectedIncidentId)) {
      setSelectedIncidentId(activeIncidents[0].id);
    }
  }, [activeIncidents, selectedIncidentId]);

  const ambulanceLookup = useMemo(() => {
    const map = new Map();
    trackingAmbulances.forEach((amb) => {
      [amb.id, amb.label].filter(Boolean).forEach((key) => map.set(String(key).trim(), amb));
    });
    return map;
  }, [trackingAmbulances]);
  const availableAmbulances = useMemo(
    () => trackingAmbulances.filter((item) => item.liveStatus === "AVAILABLE").length,
    [trackingAmbulances]
  );
  const sortedTrafficCommands = useMemo(
    () =>
      [...deferredTrafficCommands].sort(
        (a, b) => toDateMs(readField(b, ["createdAt"], 0)) - toDateMs(readField(a, ["createdAt"], 0))
      ),
    [deferredTrafficCommands]
  );
  const latestCommand = sortedTrafficCommands[0] || null;
  const lockedSignals = useMemo(
    () =>
      deferredSystemLocks.filter((item) => normalizeStatus(readField(item, ["status", "lockStatus"], "")) === "LOCKED")
        .length,
    [deferredSystemLocks]
  );
  const selectedIncident = useMemo(
    () => activeIncidents.find((incident) => incident.id === selectedIncidentId) || activeIncidents[0] || null,
    [activeIncidents, selectedIncidentId]
  );
  const selectedInsurance = selectedIncident ? getInsuranceInfo(selectedIncident) : null;
  const selectedFamilyContacts = selectedIncident ? getFamilyContacts(selectedIncident) : [];
  const selectedMedicalHistory = selectedIncident ? getMedicalHistory(selectedIncident) : "No medical history listed";
  const responsiveTwoColumnStyle = useMemo(
    () => ({
      ...styles.twoColumn,
      gridTemplateColumns: isNarrowScreen ? "1fr" : styles.twoColumn.gridTemplateColumns
    }),
    [isNarrowScreen]
  );
  const responsiveMedicalGridStyle = useMemo(
    () => ({
      ...styles.medicalGrid,
      gridTemplateColumns: isNarrowScreen ? "1fr" : styles.medicalGrid.gridTemplateColumns
    }),
    [isNarrowScreen]
  );

  return (
    <div style={styles.page}>
      <header style={styles.header}>
        <div>
          <h1 style={styles.title}>Ambulance Operations Dashboard</h1>
          <div style={styles.subtitle}>Shared Firebase state for ambulances, accidents, traffic commands, and system locks.</div>
        </div>
        <a href={hospitalDashboardUrl} style={styles.headerLink}>
          Open Hospital Dashboard
        </a>
      </header>

      {syncIssues.length > 0 && (
        <div style={styles.warningBanner}>
          Live sync issue for: {syncIssues.join(", ")}. The dashboard may be showing stale data.
        </div>
      )}

      <section style={styles.metricGrid}>
        <div style={styles.metricCard}>
          <div style={styles.metricLabel}>Active Incidents</div>
          <div style={styles.metricValue}>{activeIncidents.length}</div>
        </div>
        <div style={styles.metricCard}>
          <div style={styles.metricLabel}>Available Ambulances</div>
          <div style={styles.metricValue}>{availableAmbulances}</div>
        </div>
        <div style={styles.metricCard}>
          <div style={styles.metricLabel}>Traffic Commands</div>
          <div style={styles.metricValue}>{trafficCommands.length}</div>
        </div>
        <div style={styles.metricCard}>
          <div style={styles.metricLabel}>Locked Signals</div>
          <div style={styles.metricValue}>{lockedSignals}</div>
        </div>
      </section>

      <section style={responsiveTwoColumnStyle}>
        <div style={styles.panel}>
          <h2 style={styles.sectionTitle}>Victim Medical Emergency Details</h2>
          {!selectedIncident && <div style={styles.empty}>No active incidents.</div>}
          {selectedIncident && (
            <div style={styles.medicalProfile}>
              <div style={styles.medicalHero}>
                <div>
                  <div style={styles.medicalEyebrow}>Victim</div>
                  <div style={styles.medicalName}>{getVictimName(selectedIncident)}</div>
                  <div style={styles.medicalMeta}>
                    Status: {normalizeStatus(readField(selectedIncident, ["accidentStatus", "status"], "PENDING"))}
                  </div>
                  <div style={styles.medicalMeta}>
                    Location: {readField(selectedIncident, ["accidentAddress", "locationName", "address", "locationText", "placeName"], "Unknown")}
                  </div>
                </div>
                <div style={styles.bloodBadge}>
                  <span style={styles.bloodBadgeLabel}>Required Blood Group</span>
                  <span style={styles.bloodBadgeValue}>
                    {String(readField(selectedIncident, ["bloodGroup", "blood_group", "bloodType"], "UNKNOWN")).toUpperCase()}
                  </span>
                </div>
              </div>

              <div style={responsiveMedicalGridStyle}>
                <div style={styles.medicalCard}>
                  <div style={styles.medicalCardTitle}>Medical History</div>
                  <div style={styles.medicalCardValue}>{selectedMedicalHistory}</div>
                </div>

                <div style={styles.medicalCard}>
                  <div style={styles.medicalCardTitle}>Insurance Policy Details</div>
                  <div style={styles.detailRow}><strong>Provider:</strong> {selectedInsurance?.provider || "Not available"}</div>
                  <div style={styles.detailRow}><strong>Policy Number:</strong> {selectedInsurance?.policyNumber || "Not available"}</div>
                  <div style={styles.detailRow}><strong>Member ID:</strong> {selectedInsurance?.memberId || "Not available"}</div>
                  <div style={styles.detailRow}><strong>Plan:</strong> {selectedInsurance?.planName || "Not available"}</div>
                  <div style={styles.detailRow}><strong>Status:</strong> {selectedInsurance?.coverageStatus || "Not available"}</div>
                </div>

                <div style={styles.medicalCard}>
                  <div style={styles.medicalCardTitle}>Family Contact Details</div>
                  {selectedFamilyContacts.length > 0 ? (
                    <div style={styles.contactList}>
                      {selectedFamilyContacts.map((contact, index) => (
                        <div key={`${contact}-${index}`} style={styles.contactItem}>
                          {contact}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={styles.medicalCardValue}>No family contact details available.</div>
                  )}
                </div>

                <div style={styles.medicalCard}>
                  <div style={styles.medicalCardTitle}>Dispatch Snapshot</div>
                  <div style={styles.detailRow}>
                    <strong>Assigned Ambulance:</strong> {ambulanceLookup.get(getAssignedAmbulanceId(selectedIncident))?.label || getAssignedAmbulanceId(selectedIncident) || "Not assigned"}
                  </div>
                  <div style={styles.detailRow}>
                    <strong>Emergency Contact:</strong> {readField(selectedIncident, ["emergencyContact", "contact", "guardianContact"], "Not available")}
                  </div>
                  <div style={styles.detailRow}>
                    <strong>Trauma Level:</strong> {readField(selectedIncident, ["traumaLevel", "priority", "severity"], "UNSPECIFIED")}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        <div style={styles.panel}>
          <h2 style={styles.sectionTitle}>Shared Control State</h2>
          <div style={styles.stack}>
            <div style={styles.infoCard}>
              <div style={styles.infoLabel}>Latest Traffic Command</div>
              <div style={styles.infoValue}>
                {latestCommand
                  ? `${readField(latestCommand, ["ambulanceId"], "Unknown")} -> ${readField(latestCommand, ["command"], "Unknown")}`
                  : "No commands"}
              </div>
            </div>
            <div style={styles.infoCard}>
              <div style={styles.infoLabel}>Hospital</div>
              <div style={styles.infoValue}>{hospitalName}</div>
              <div style={styles.infoSubtle}>
                {hospitalLatLng[0].toFixed(6)}, {hospitalLatLng[1].toFixed(6)}
              </div>
              <div style={styles.infoSubtle}>
                Beds: {hospitalAvailableBeds} | ICU: {hospitalIcuBeds} | Ready: {hospitalEmergencyReady ? "Yes" : "No"}
              </div>
              <div style={styles.infoSubtle}>Last update: {hospitalLastUpdated ? new Date(hospitalLastUpdated).toLocaleString() : "Not synced"}</div>
            </div>
            <div style={styles.infoCard}>
              <div style={styles.infoLabel}>Hospital Capabilities</div>
              <div style={styles.infoSubtle}>Blood Bank: {formatHospitalList(hospitalBloodGroups)}</div>
              <div style={styles.infoSubtle}>Specialists: {formatHospitalList(hospitalSpecialists)}</div>
              <div style={styles.infoSubtle}>Doctors: {formatHospitalList(hospitalDoctors)}</div>
              {hospitalCapabilityDetails && <div style={styles.infoSubtle}>{hospitalCapabilityDetails}</div>}
            </div>
            <div style={styles.listBox}>
              <div style={styles.listTitle}>System Locks</div>
              {deferredSystemLocks.length === 0 && <div style={styles.empty}>No system lock records.</div>}
              {deferredSystemLocks.slice(0, 5).map((item) => (
                <div key={item.id} style={styles.listRow}>
                  <strong>{readField(item, ["signalId", "lockId", "name"], item.id)}</strong>
                  <span>{normalizeStatus(readField(item, ["status", "lockStatus"], "UNKNOWN"))}</span>
                </div>
              ))}
            </div>
            <div style={styles.listBox}>
              <div style={styles.listTitle}>Traffic Commands</div>
              {sortedTrafficCommands.length === 0 && <div style={styles.empty}>No traffic command records.</div>}
              {sortedTrafficCommands.slice(0, 5).map((item) => (
                  <div key={item.id} style={styles.listRow}>
                    <strong>{readField(item, ["ambulanceId"], "Unknown")}</strong>
                    <span>{readField(item, ["command"], "UNKNOWN")}</span>
                  </div>
                ))}
            </div>
          </div>
        </div>
      </section>

      <section style={styles.panel}>
        <h2 style={styles.sectionTitle}>Incident Dispatch Board</h2>
        {activeIncidents.length === 0 && <div style={styles.empty}>No active incidents.</div>}
        <div style={styles.incidentGrid}>
          {activeIncidents.map((incident) => {
            const assigned = ambulanceLookup.get(getAssignedAmbulanceId(incident));
            const accidentLatLng = getAccidentLocation(incident);
            const ambulanceLatLng = assigned
              ? assigned.lat != null && assigned.lng != null ? [assigned.lat, assigned.lng] : null
              : null;
            const distance = getDistanceMeters(ambulanceLatLng, accidentLatLng);

            return (
              <div
                key={incident.id}
                style={{
                  ...styles.incidentCard,
                  borderColor: selectedIncident?.id === incident.id ? "#0f766e" : "#d1fae5",
                  boxShadow: selectedIncident?.id === incident.id ? "0 0 0 2px rgba(15, 118, 110, 0.12)" : "none"
                }}
              >
                <div style={styles.incidentTitle}>{getVictimName(incident)}</div>
                <div style={styles.incidentLine}>Accident: {normalizeStatus(readField(incident, ["accidentStatus", "status"], "PENDING"))}</div>
                <div style={styles.incidentLine}>Ambulance: {assigned?.label || getAssignedAmbulanceId(incident) || "Not assigned"}</div>
                <div style={styles.incidentLine}>Distance: {formatDistance(distance)}</div>
                <button type="button" style={styles.selectButton} onClick={() => setSelectedIncidentId(incident.id)}>
                  View Medical Details
                </button>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

export default function App() {
  const isHospitalDashboard = window.location.pathname.startsWith("/hospital-dashboard");
  return isHospitalDashboard ? <HospitalDashboard /> : <AmbulanceDashboard />;
}

const styles = {
  page: {
    minHeight: "100vh",
    padding: 20,
    background: "linear-gradient(120deg, #f0fdf4 0%, #dcfce7 45%, #ecfeff 100%)",
    color: "#0f172a",
    fontFamily: "Segoe UI, Arial, sans-serif"
  },
  header: {
    display: "flex",
    justifyContent: "space-between",
    gap: 16,
    alignItems: "flex-start",
    flexWrap: "wrap",
    marginBottom: 18
  },
  title: {
    margin: 0,
    fontSize: 34
  },
  subtitle: {
    marginTop: 6,
    color: "#334155"
  },
  headerLink: {
    background: "#0f172a",
    color: "#fff",
    textDecoration: "none",
    fontWeight: 600,
    borderRadius: 8,
    padding: "10px 12px"
  },
  metricGrid: {
    display: "grid",
    gap: 12,
    gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
    marginBottom: 18
  },
  metricCard: {
    background: "#fff",
    border: "1px solid #bae6fd",
    borderRadius: 12,
    padding: 14
  },
  metricLabel: {
    fontSize: 12,
    color: "#0c4a6e"
  },
  metricValue: {
    fontSize: 28,
    fontWeight: 700,
    marginTop: 4
  },
  twoColumn: {
    display: "grid",
    gridTemplateColumns: "2fr 1fr",
    gap: 16,
    marginBottom: 18
  },
  panel: {
    background: "#fff",
    border: "1px solid #d1d5db",
    borderRadius: 12,
    padding: 14
  },
  sectionTitle: {
    margin: "0 0 12px 0",
    fontSize: 20
  },
  stack: {
    display: "grid",
    gap: 12
  },
  medicalProfile: {
    display: "grid",
    gap: 14
  },
  medicalHero: {
    display: "flex",
    justifyContent: "space-between",
    gap: 16,
    flexWrap: "wrap",
    alignItems: "flex-start",
    padding: 16,
    borderRadius: 14,
    background: "linear-gradient(135deg, #fff7ed, #fef2f2)",
    border: "1px solid #fdba74"
  },
  medicalEyebrow: {
    fontSize: 12,
    color: "#9a3412",
    textTransform: "uppercase",
    letterSpacing: "0.08em"
  },
  medicalName: {
    fontSize: 30,
    fontWeight: 800,
    marginTop: 4
  },
  medicalMeta: {
    marginTop: 6,
    color: "#475569",
    fontSize: 14
  },
  bloodBadge: {
    minWidth: 220,
    borderRadius: 14,
    background: "#991b1b",
    color: "#ffffff",
    padding: "14px 16px",
    display: "grid",
    gap: 6
  },
  bloodBadgeLabel: {
    fontSize: 12,
    textTransform: "uppercase",
    letterSpacing: "0.08em",
    opacity: 0.8
  },
  bloodBadgeValue: {
    fontSize: 34,
    fontWeight: 800
  },
  medicalGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
    gap: 12
  },
  medicalCard: {
    border: "1px solid #e2e8f0",
    background: "#f8fafc",
    borderRadius: 12,
    padding: 14
  },
  medicalCardTitle: {
    fontSize: 16,
    fontWeight: 700,
    marginBottom: 10
  },
  medicalCardValue: {
    color: "#334155",
    lineHeight: 1.6
  },
  detailRow: {
    fontSize: 14,
    color: "#334155",
    marginBottom: 8,
    lineHeight: 1.5
  },
  contactList: {
    display: "grid",
    gap: 8
  },
  contactItem: {
    padding: "10px 12px",
    borderRadius: 10,
    background: "#ffffff",
    border: "1px solid #e2e8f0",
    fontSize: 14,
    color: "#334155"
  },
  infoCard: {
    border: "1px solid #dbeafe",
    background: "#f8fafc",
    borderRadius: 10,
    padding: 12
  },
  infoLabel: {
    fontSize: 12,
    color: "#64748b"
  },
  infoValue: {
    fontWeight: 700,
    marginTop: 4
  },
  infoSubtle: {
    fontSize: 12,
    color: "#475569",
    marginTop: 4
  },
  warningBanner: {
    marginBottom: 18,
    border: "1px solid #f59e0b",
    background: "#fffbeb",
    color: "#92400e",
    borderRadius: 12,
    padding: "12px 14px",
    lineHeight: 1.5
  },
  listBox: {
    border: "1px solid #dbeafe",
    background: "#f8fafc",
    borderRadius: 10,
    padding: 12
  },
  listTitle: {
    fontWeight: 700,
    marginBottom: 8
  },
  listRow: {
    display: "flex",
    justifyContent: "space-between",
    gap: 10,
    padding: "8px 0",
    borderBottom: "1px solid #e2e8f0"
  },
  empty: {
    color: "#64748b"
  },
  incidentGrid: {
    display: "grid",
    gap: 12,
    gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))"
  },
  incidentCard: {
    border: "1px solid #d1fae5",
    borderRadius: 10,
    padding: 12,
    background: "#f8fafc"
  },
  selectButton: {
    marginTop: 8,
    border: "1px solid #0f766e",
    borderRadius: 8,
    background: "#ffffff",
    color: "#0f766e",
    padding: "8px 10px",
    cursor: "pointer",
    fontWeight: 600
  },
  incidentTitle: {
    fontWeight: 700,
    marginBottom: 8
  },
  incidentLine: {
    fontSize: 14,
    marginBottom: 4
  }
};
