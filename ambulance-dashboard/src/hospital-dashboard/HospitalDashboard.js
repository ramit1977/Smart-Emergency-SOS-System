import { useEffect, useMemo, useState } from "react";
import {
  collection,
  doc,
  onSnapshot,
  serverTimestamp,
  updateDoc
} from "firebase/firestore";
import { db } from "../firebase";

const normalizeStatus = (status) =>
  typeof status === "string" ? status.trim().toUpperCase() : "";

const getVictimName = (accident) => {
  const value =
    accident?.userName ??
    accident?.username ??
    accident?.user_name ??
    accident?.victimName ??
    accident?.victim_name ??
    accident?.name ??
    accident?.victim ??
    accident?.patientName ??
    null;

  if (value == null) return "Unknown Victim";
  const text = String(value).trim();
  return text || "Unknown Victim";
};

const getBloodGroup = (accident) => {
  const value =
    accident?.bloodGroup ??
    accident?.blood_group ??
    accident?.bloodgroup ??
    accident?.bloodType ??
    accident?.blood ??
    null;

  if (value == null) return "UNKNOWN";
  return String(value).toUpperCase();
};

const getTimestampMs = (value) => {
  if (!value) return 0;
  if (typeof value === "number") return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value?.toMillis === "function") return value.toMillis();
  if (typeof value?.seconds === "number") return value.seconds * 1000;
  return 0;
};

const toFiniteNumber = (value) => {
  const num = typeof value === "number" ? value : Number.parseFloat(value);
  return Number.isFinite(num) ? num : null;
};

const normalizePoint = (lat, lng) => {
  const normalizedLat = toFiniteNumber(lat);
  const normalizedLng = toFiniteNumber(lng);
  if (normalizedLat == null || normalizedLng == null) return null;
  return { lat: normalizedLat, lng: normalizedLng };
};

const getDistanceMeters = (lat1, lng1, lat2, lng2) => {
  const toRad = (v) => (v * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);

  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

const formatDistance = (distanceMeters) => {
  if (!Number.isFinite(distanceMeters)) return "-";
  if (distanceMeters < 1000) return `${Math.round(distanceMeters)} m`;
  return `${(distanceMeters / 1000).toFixed(1)} km`;
};

function HospitalDashboard() {
  const [accidents, setAccidents] = useState([]);
  const [ambulances, setAmbulances] = useState([]);
  const [hospitals, setHospitals] = useState([]);
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");

  useEffect(() => {
    const unsubAccidents = onSnapshot(collection(db, "accidents"), (snap) => {
      setAccidents(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    });

    const unsubAmbulances = onSnapshot(collection(db, "ambulances"), (snap) => {
      setAmbulances(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    });

    const unsubHospitals = onSnapshot(collection(db, "hospitals"), (snap) => {
      setHospitals(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    });

    return () => {
      unsubAccidents();
      unsubAmbulances();
      unsubHospitals();
    };
  }, []);

  const ambulanceMap = useMemo(() => {
    const map = new Map();
    ambulances.forEach((amb) => map.set(amb.id, amb));
    return map;
  }, [ambulances]);

  const hospitalRows = useMemo(() => {
    return hospitals
      .map((hospital) => {
        const point = normalizePoint(hospital.lat, hospital.lng);
        if (!point) return null;

        return {
          ...hospital,
          lat: point.lat,
          lng: point.lng
        };
      })
      .filter(Boolean)
      .sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id));
  }, [hospitals]);

  const hospitalQueue = useMemo(() => {
    const queue = accidents.filter((acc) => {
      const status = normalizeStatus(acc.status);
      return status === "DISPATCHED" || status === "ARRIVING" || status === "PICKED_UP";
    });

    return queue.sort((a, b) => {
      const aTs =
        getTimestampMs(a.timestamp) ||
        getTimestampMs(a.createdAt) ||
        getTimestampMs(a.reportedAt);
      const bTs =
        getTimestampMs(b.timestamp) ||
        getTimestampMs(b.createdAt) ||
        getTimestampMs(b.reportedAt);
      return bTs - aTs;
    });
  }, [accidents]);

  const filteredQueue = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();

    return hospitalQueue.filter((inc) => {
      const hospitalStatus = normalizeStatus(inc.hospitalStatus || "PENDING");
      if (statusFilter !== "ALL" && hospitalStatus !== statusFilter) return false;

      if (!q) return true;
      const fields = [
        inc.id,
        getVictimName(inc),
        inc.assignedAmbulanceId || "",
        getBloodGroup(inc),
        hospitalStatus
      ]
        .join(" ")
        .toLowerCase();
      return fields.includes(q);
    });
  }, [hospitalQueue, searchTerm, statusFilter]);

  const statusStats = useMemo(() => {
    const stats = { pending: 0, prepared: 0, admitted: 0, discharged: 0 };
    hospitalQueue.forEach((inc) => {
      const hs = normalizeStatus(inc.hospitalStatus || "PENDING");
      if (hs === "PREPARED") stats.prepared += 1;
      else if (hs === "ADMITTED") stats.admitted += 1;
      else if (hs === "DISCHARGED") stats.discharged += 1;
      else stats.pending += 1;
    });
    return stats;
  }, [hospitalQueue]);

  const updateHospitalStatus = async (incident, hospitalStatus) => {
    await updateDoc(doc(db, "accidents", incident.id), {
      hospitalStatus,
      hospitalUpdatedAt: serverTimestamp()
    });
  };

  return (
    <div
      style={{
        minHeight: "100vh",
        padding: 20,
        background:
          "linear-gradient(155deg, #fff7ed 0%, #ffedd5 35%, #fefce8 100%)"
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <h1 style={{ margin: 0 }}>Hospital Interface Dashboard</h1>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <a
            href="/"
            style={{
              background: "#0f172a",
              color: "#fff",
              textDecoration: "none",
              fontWeight: 600,
              borderRadius: 8,
              padding: "10px 12px",
              alignSelf: "center"
            }}
          >
            Open Command Center
          </a>
        </div>
      </div>

      <div
        style={{
          marginTop: 14,
          display: "grid",
          gap: 12,
          gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))"
        }}
      >
        <div style={{ background: "#fff", border: "1px solid #fed7aa", borderRadius: 10, padding: 12 }}>
          <div style={{ fontSize: 12, color: "#9a3412" }}>Incoming Cases</div>
          <div style={{ fontSize: 26, fontWeight: 700 }}>{hospitalQueue.length}</div>
        </div>
        <div style={{ background: "#fff", border: "1px solid #fdba74", borderRadius: 10, padding: 12 }}>
          <div style={{ fontSize: 12, color: "#9a3412" }}>Pending</div>
          <div style={{ fontSize: 26, fontWeight: 700 }}>{statusStats.pending}</div>
        </div>
        <div style={{ background: "#fff", border: "1px solid #facc15", borderRadius: 10, padding: 12 }}>
          <div style={{ fontSize: 12, color: "#854d0e" }}>Prepared</div>
          <div style={{ fontSize: 26, fontWeight: 700 }}>{statusStats.prepared}</div>
        </div>
        <div style={{ background: "#fff", border: "1px solid #86efac", borderRadius: 10, padding: 12 }}>
          <div style={{ fontSize: 12, color: "#166534" }}>Admitted</div>
          <div style={{ fontSize: 26, fontWeight: 700 }}>{statusStats.admitted}</div>
        </div>
      </div>

      <div
        style={{
          marginTop: 16,
          display: "grid",
          gap: 10,
          gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))"
        }}
      >
        <input
          type="text"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          placeholder="Search victim, incident id, ambulance, blood group"
          style={{
            borderRadius: 8,
            border: "1px solid #cbd5e1",
            padding: "10px 12px",
            fontSize: 13
          }}
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          style={{
            borderRadius: 8,
            border: "1px solid #cbd5e1",
            padding: "10px 12px",
            fontSize: 13,
            background: "#fff"
          }}
        >
          <option value="ALL">All Hospital Statuses</option>
          <option value="PENDING">PENDING</option>
          <option value="PREPARED">PREPARED</option>
          <option value="ADMITTED">ADMITTED</option>
          <option value="DISCHARGED">DISCHARGED</option>
        </select>
      </div>

      <div style={{ marginTop: 18 }}>
        {hospitalQueue.length === 0 && (
          <div style={{ color: "#475569" }}>No active incoming ambulance cases.</div>
        )}
        {hospitalQueue.length > 0 && filteredQueue.length === 0 && (
          <div style={{ color: "#475569" }}>No cases match current filters.</div>
        )}
        {filteredQueue.map((inc) => {
          const hospitalStatus = normalizeStatus(inc.hospitalStatus || "PENDING");
          const assignedAmbulance = ambulanceMap.get(inc.assignedAmbulanceId);
          const ambulanceStatus = normalizeStatus(assignedAmbulance?.status || "UNKNOWN");
          const ambulancePoint = normalizePoint(assignedAmbulance?.lat, assignedAmbulance?.lng);
          const nearbyHospitals = ambulancePoint
            ? hospitalRows
                .map((hospital) => ({
                  ...hospital,
                  distanceMeters: getDistanceMeters(
                    ambulancePoint.lat,
                    ambulancePoint.lng,
                    hospital.lat,
                    hospital.lng
                  )
                }))
                .sort((a, b) => a.distanceMeters - b.distanceMeters)
            : [];

          return (
            <div
              key={inc.id}
              style={{
                background: "#fff",
                border: "1px solid #e2e8f0",
                borderRadius: 10,
                padding: 12,
                marginBottom: 10
              }}
            >
              <div
                style={{
                  display: "grid",
                  gap: 8,
                  gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))"
                }}
              >
                <div>
                  <div style={{ fontSize: 12, color: "#64748b" }}>Victim</div>
                  <div style={{ fontWeight: 700 }}>{getVictimName(inc)}</div>
                  <div style={{ marginTop: 2, fontSize: 12, color: "#334155" }}>Incident: {inc.id}</div>
                </div>
                <div>
                  <div style={{ fontSize: 12, color: "#64748b" }}>Blood Group</div>
                  <div style={{ fontWeight: 700 }}>{getBloodGroup(inc)}</div>
                  <div style={{ marginTop: 2, fontSize: 12, color: "#334155" }}>
                    Dispatch Status: {normalizeStatus(inc.status) || "UNKNOWN"}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 12, color: "#64748b" }}>Ambulance</div>
                  <div style={{ fontWeight: 700 }}>{inc.assignedAmbulanceId || "Not Assigned"}</div>
                  <div style={{ marginTop: 2, fontSize: 12, color: "#334155" }}>
                    Ambulance Status: {ambulanceStatus}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 12, color: "#64748b" }}>Hospital Status</div>
                  <div style={{ fontWeight: 700 }}>{hospitalStatus}</div>
                </div>
              </div>

              <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  onClick={() => updateHospitalStatus(inc, "PENDING")}
                  style={{
                    border: "1px solid #cbd5e1",
                    background: "#f8fafc",
                    borderRadius: 8,
                    padding: "7px 10px",
                    fontWeight: 600,
                    cursor: "pointer"
                  }}
                >
                  Mark Pending
                </button>
                <button
                  onClick={() => updateHospitalStatus(inc, "PREPARED")}
                  style={{
                    border: "1px solid #f59e0b",
                    background: "#fffbeb",
                    borderRadius: 8,
                    padding: "7px 10px",
                    fontWeight: 600,
                    cursor: "pointer"
                  }}
                >
                  Mark Prepared
                </button>
                <button
                  onClick={() => updateHospitalStatus(inc, "ADMITTED")}
                  style={{
                    border: "1px solid #16a34a",
                    background: "#f0fdf4",
                    borderRadius: 8,
                    padding: "7px 10px",
                    fontWeight: 600,
                    cursor: "pointer"
                  }}
                >
                  Mark Admitted
                </button>
                <button
                  onClick={() => updateHospitalStatus(inc, "DISCHARGED")}
                  style={{
                    border: "1px solid #6366f1",
                    background: "#eef2ff",
                    borderRadius: 8,
                    padding: "7px 10px",
                    fontWeight: 600,
                    cursor: "pointer"
                  }}
                >
                  Mark Discharged
                </button>
              </div>

              <div
                style={{
                  marginTop: 12,
                  borderTop: "1px solid #e2e8f0",
                  paddingTop: 12
                }}
              >
                <div style={{ fontSize: 12, color: "#64748b", marginBottom: 6 }}>
                  Nearby Hospitals Ranked By Ambulance Distance
                </div>
                {!assignedAmbulance && (
                  <div style={{ fontSize: 13, color: "#475569" }}>
                    No assigned ambulance found for this incident yet.
                  </div>
                )}
                {assignedAmbulance && !ambulancePoint && (
                  <div style={{ fontSize: 13, color: "#475569" }}>
                    Ambulance location is not available yet.
                  </div>
                )}
                {assignedAmbulance && ambulancePoint && nearbyHospitals.length === 0 && (
                  <div style={{ fontSize: 13, color: "#475569" }}>
                    No hospital coordinates are available.
                  </div>
                )}
                {nearbyHospitals.map((hospital, index) => (
                  <div
                    key={`${inc.id}-${hospital.id}`}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "auto 1fr auto",
                      gap: 10,
                      alignItems: "center",
                      padding: "8px 10px",
                      borderRadius: 8,
                      background: index === 0 ? "#ecfdf5" : "#f8fafc",
                      border: index === 0 ? "1px solid #86efac" : "1px solid #e2e8f0",
                      marginBottom: 8
                    }}
                  >
                    <div style={{ fontWeight: 700, color: index === 0 ? "#166534" : "#334155" }}>
                      #{index + 1}
                    </div>
                    <div>
                      <div style={{ fontWeight: 700 }}>{hospital.name ?? hospital.id}</div>
                      <div style={{ fontSize: 12, color: "#64748b" }}>
                        {hospital.lat.toFixed(4)}, {hospital.lng.toFixed(4)}
                      </div>
                    </div>
                    <div style={{ fontWeight: 700, color: index === 0 ? "#166534" : "#0f172a" }}>
                      {formatDistance(hospital.distanceMeters)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default HospitalDashboard;
