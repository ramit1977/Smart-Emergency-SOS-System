import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "leaflet/dist/leaflet.css";

import {
  collection,
  addDoc,
  onSnapshot,
  doc,
  updateDoc,
  deleteDoc,
  getDoc,
  setDoc,
  serverTimestamp,
  runTransaction
} from "firebase/firestore";

import { db } from "./firebase";

import {
  MapContainer,
  TileLayer,
  Marker,
  Polyline,
  useMap
} from "react-leaflet";

import L from "leaflet";

import markerIcon from "leaflet/dist/images/marker-icon.png";
import markerShadow from "leaflet/dist/images/marker-shadow.png";

import ambulanceImg from "./assets/ambulance.png";
import crashImg from "./assets/crash.png";
import hospitalImg from "./assets/hospital.png";

const DefaultIcon = L.icon({
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
  iconSize: [25, 41],
  iconAnchor: [12, 41]
});

L.Marker.prototype.options.icon = DefaultIcon;

const normalizeStatus = (status) =>
  typeof status === "string" ? status.trim().toUpperCase() : "";

const isUserCancelledStatus = (status) => {
  const normalized = normalizeStatus(status);
  return (
    normalized === "CANCELLED" ||
    normalized === "CANCELLED_BY_USER" ||
    normalized === "I_AM_SAFE" ||
    normalized === "SAFE"
  );
};

const getStatusColor = (status) => {
  const normalized = normalizeStatus(status);
  if (normalized === "AVAILABLE") return "#16a34a";
  if (normalized === "ARRIVING") return "#2563eb";
  if (normalized === "PICKED_UP") return "#d97706";
  return "#6b7280";
};

const ambulanceIcon = (angle = 0, status = "AVAILABLE") => {
  const color = getStatusColor(status);

  return L.divIcon({
    className: "ambulance-icon",
    html: `<div class="ambulance-rotate" style="
      width:42px;
      height:42px;
      transform:rotate(${angle}deg);
      transform-origin:center;
      transition: transform 0.12s linear;
    ">
      <img src="${ambulanceImg}" class="ambulance-pulse" style="
        width:42px;
        height:42px;
        border:2px solid ${color};
        border-radius:50%;
        box-shadow:0 0 10px ${color};
        background:rgba(255,255,255,0.82);
        box-sizing:border-box;
      " />
    </div>`,
    iconSize: [42, 42],
    iconAnchor: [21, 21]
  });
};

const crashIcon = L.divIcon({
  className: "crash-icon",
  html: `<img src="${crashImg}" style="width:100%;height:100%;" />`,
  iconSize: [40, 40],
  iconAnchor: [20, 20]
});

const hospitalIcon = L.divIcon({
  className: "hospital-icon",
  html: `<img src="${hospitalImg}" style="width:100%;height:100%;" />`,
  iconSize: [45, 45],
  iconAnchor: [22, 22]
});

const getSignalColor = (state) => {
  const normalized = normalizeStatus(state);
  if (normalized === "GREEN") return "#16a34a";
  if (normalized === "YELLOW") return "#eab308";
  return "#dc2626";
};

const getAlertStyle = (type) => {
  if (type === "warning") {
    return { bg: "#fff7ed", border: "#fdba74", text: "#9a3412" };
  }
  if (type === "error") {
    return { bg: "#fef2f2", border: "#fca5a5", text: "#991b1b" };
  }
  return { bg: "#eff6ff", border: "#93c5fd", text: "#1e3a8a" };
};

const trafficSignalIcon = (state = "RED") => {
  const color = getSignalColor(state);
  return L.divIcon({
    className: "traffic-signal-icon",
    html: `<div style="
      width:16px;
      height:16px;
      border-radius:50%;
      background:${color};
      border:2px solid #111827;
      box-shadow:0 0 8px ${color};
    "></div>`,
    iconSize: [16, 16],
    iconAnchor: [8, 8]
  });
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

const getTravelTimeSeconds = async (slat, slng, elat, elng) => {
  const start = normalizePoint(slat, slng);
  const end = normalizePoint(elat, elng);
  if (!start || !end) return Infinity;

  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${start.lng},${start.lat};${end.lng},${end.lat}?overview=false`;
    const res = await fetch(url);
    const data = await res.json();
    const duration = data?.routes?.[0]?.duration;

    if (typeof duration === "number" && Number.isFinite(duration)) {
      return duration;
    }
  } catch {}

  const fallbackMps = 12;
  const fallbackDistance = getDistanceMeters(start.lat, start.lng, end.lat, end.lng);
  return fallbackDistance / fallbackMps;
};

const getEtaMinutesFromDistance = (distanceMeters) => {
  const speedMps = 18;
  return distanceMeters / speedMps / 60;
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
  return String(value);
};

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

const getAccidentStatus = (accident) =>
  normalizeStatus(accident?.status ?? accident?.accidentStatus);

const getAssignedAmbulanceId = (accident) => {
  const value = accident?.ambulanceId ?? accident?.assignedAmbulanceId ?? "";
  return String(value).trim();
};

const getHospitalStatus = (accident) => normalizeStatus(accident?.hospitalStatus);

const getTimestampMs = (value) => {
  if (!value) return 0;
  if (typeof value === "number") return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value?.toMillis === "function") return value.toMillis();
  if (typeof value?.seconds === "number") return value.seconds * 1000;
  return 0;
};

const normalizeTextList = (value) => {
  if (value == null) return [];

  if (Array.isArray(value)) {
    return value
      .flatMap((item) => normalizeTextList(item))
      .filter(Boolean);
  }

  if (typeof value === "string") {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }

  if (typeof value === "object") {
    return Object.entries(value)
      .filter(([, itemValue]) => {
        if (typeof itemValue === "boolean") return itemValue;
        if (typeof itemValue === "number") return itemValue > 0;
        if (typeof itemValue === "string") return itemValue.trim().length > 0;
        return itemValue != null;
      })
      .map(([key, itemValue]) => {
        if (typeof itemValue === "number") return `${key}: ${itemValue}`;
        if (typeof itemValue === "string" && itemValue.trim() && itemValue.trim() !== key) {
          return `${key}: ${itemValue.trim()}`;
        }
        return key;
      });
  }

  return [];
};

const getHospitalBloodGroups = (hospital) => {
  return normalizeTextList(
    hospital?.bloodGroups ??
      hospital?.blood_groups ??
      hospital?.availableBloodGroups ??
      hospital?.available_blood_groups ??
      hospital?.bloodBank ??
      hospital?.blood_bank ??
      hospital?.bloodInventory ??
      hospital?.blood_inventory
  );
};

const getHospitalSpecialists = (hospital) => {
  return normalizeTextList(
    hospital?.specialists ??
      hospital?.specialistDoctors ??
      hospital?.specialist_doctors ??
      hospital?.departments
  );
};

const getHospitalDoctors = (hospital) => {
  return normalizeTextList(
    hospital?.qualifiedDoctors ??
      hospital?.qualified_doctors ??
      hospital?.doctors ??
      hospital?.availableDoctors ??
      hospital?.available_doctors
  );
};

const formatDistanceKm = (distanceMeters) => {
  if (!Number.isFinite(distanceMeters)) return "-";
  if (distanceMeters < 1000) return `${Math.round(distanceMeters)} m`;
  return `${(distanceMeters / 1000).toFixed(1)} km`;
};

function AutoFitBounds({ points, enabled }) {
  const map = useMap();

  useEffect(() => {
    if (!enabled || points.length === 0) return;

    const bounds = L.latLngBounds(points.map(([lat, lng]) => L.latLng(lat, lng)));
    if (!bounds.isValid()) return;

    map.fitBounds(bounds, { padding: [40, 40], maxZoom: 14 });
  }, [map, points, enabled]);

  return null;
}

function App() {
  const [accidents, setAccidents] = useState([]);
  const [ambulances, setAmbulances] = useState([]);
  const [hospitals, setHospitals] = useState([]);
  const [routes, setRoutes] = useState({});
  const [moving, setMoving] = useState(false);
  const [, setMovingAmbulanceId] = useState(null);
  const [localAmbulances, setLocalAmbulances] = useState({});
  const [completedToday, setCompletedToday] = useState(0);
  const [hiddenAccidentSpots, setHiddenAccidentSpots] = useState(new Set());
  const [trafficSignals, setTrafficSignals] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [showAccidentLayer, setShowAccidentLayer] = useState(true);
  const [showAmbulanceLayer, setShowAmbulanceLayer] = useState(true);
  const [showRouteLayer, setShowRouteLayer] = useState(true);
  const [showSignalLayer, setShowSignalLayer] = useState(true);
  const [isMapExpanded, setIsMapExpanded] = useState(false);
  const [isIncidentQueueExpanded, setIsIncidentQueueExpanded] = useState(false);
  const [isTrafficQueueExpanded, setIsTrafficQueueExpanded] = useState(false);
  const [isAuditLogExpanded, setIsAuditLogExpanded] = useState(false);
  const [isAutomationLeader, setIsAutomationLeader] = useState(false);
  const [auditLog, setAuditLog] = useState([]);
  const [incidentSearchTerm, setIncidentSearchTerm] = useState("");
  const [incidentStatusFilter, setIncidentStatusFilter] = useState("ALL");

  const movingAmbulanceIdRef = useRef(null);
  const completedAccidentsRef = useRef(new Set());
  const signalCooldownRef = useRef({});
  const seenAccidentIdsRef = useRef(new Set());
  const noAmbulanceAlertRef = useRef(false);
  const offlineSignalsRef = useRef(new Set());
  const clientIdRef = useRef(`client-${Math.random().toString(36).slice(2, 10)}`);
  const ambulanceSeededRef = useRef(false);
  const signalsSeededRef = useRef(false);
  const staleCleanupRef = useRef(new Set());
  const staleDeleteScheduledRef = useRef(new Set());
  const cancelHandledRef = useRef(new Set());
  const accidentsRef = useRef([]);
  const prevAccidentsMapRef = useRef(new Map());
  const prevAmbulancesMapRef = useRef(new Map());

  const DEFAULT_HOSPITAL_LAT = 18.531;
  const DEFAULT_HOSPITAL_LNG = 73.856;
  const AMBULANCE_HEADING_OFFSET_DEG = 180;
  const SIGNAL_RADIUS_METERS = 220;
  const SIGNAL_OVERRIDE_SECONDS = 25;
  const SIGNAL_COMMAND_COOLDOWN_MS = 12000;
  const MAX_ALERTS = 8;
  const LEADER_LOCK_TTL_MS = 15000;
  const LEADER_HEARTBEAT_MS = 5000;
  const LEADER_LOCK_DOC_ID = "automation_leader";
  const STALE_WAITING_MS = 15 * 60 * 1000;
  const MAX_AUDIT_LOG = 30;
  const shouldUseLeaderElection = process.env.REACT_APP_USE_LEADER_ELECTION !== "false";
  const hospitalDashboardUrl = "/hospital";

  const pushAlert = useCallback((type, message) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setAlerts((prev) => [{ id, type, message, ts: Date.now() }, ...prev].slice(0, MAX_ALERTS));
    setAuditLog((prev) => [
      {
        id: `${id}-audit`,
        kind: "alert",
        message: `[${type.toUpperCase()}] ${message}`,
        ts: Date.now()
      },
      ...prev
    ].slice(0, MAX_AUDIT_LOG));
  }, []);

  const pushAudit = useCallback((kind, message) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setAuditLog((prev) => [{ id, kind, message, ts: Date.now() }, ...prev].slice(0, MAX_AUDIT_LOG));
  }, []);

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

  const primaryHospital = useMemo(() => {
    return (
      hospitalRows[0] ?? {
        id: "default_hospital",
        name: "Default Hospital",
        lat: DEFAULT_HOSPITAL_LAT,
        lng: DEFAULT_HOSPITAL_LNG
      }
    );
  }, [DEFAULT_HOSPITAL_LAT, DEFAULT_HOSPITAL_LNG, hospitalRows]);

  const getNearestHospital = useCallback(
    (lat, lng) => {
      const point = normalizePoint(lat, lng);
      if (!point || hospitalRows.length === 0) return primaryHospital;

      return hospitalRows.reduce((best, hospital) => {
        if (!best) return hospital;

        const hospitalDistance = getDistanceMeters(point.lat, point.lng, hospital.lat, hospital.lng);
        const bestDistance = getDistanceMeters(point.lat, point.lng, best.lat, best.lng);
        return hospitalDistance < bestDistance ? hospital : best;
      }, null) ?? primaryHospital;
    },
    [hospitalRows, primaryHospital]
  );

  useEffect(() => {
    if (!shouldUseLeaderElection) {
      setIsAutomationLeader(true);
      return;
    }

    let isMounted = true;
    const lockRef = doc(db, "system_locks", LEADER_LOCK_DOC_ID);
    const ownerId = clientIdRef.current;

    const heartbeat = async () => {
      const now = Date.now();
      try {
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(lockRef);

          if (!snap.exists()) {
            tx.set(lockRef, {
              ownerId,
              expiresAtMs: now + LEADER_LOCK_TTL_MS,
              updatedAt: serverTimestamp()
            });
            return;
          }

          const data = snap.data();
          const expired = typeof data?.expiresAtMs !== "number" || data.expiresAtMs <= now;
          const isOwner = data?.ownerId === ownerId;

          if (expired || isOwner) {
            tx.set(
              lockRef,
              {
                ownerId,
                expiresAtMs: now + LEADER_LOCK_TTL_MS,
                updatedAt: serverTimestamp()
              },
              { merge: true }
            );
          }
        });

        const snap = await getDoc(lockRef);
        const data = snap.data();
        const leaderNow =
          data?.ownerId === ownerId &&
          typeof data?.expiresAtMs === "number" &&
          data.expiresAtMs > Date.now();

        if (isMounted) setIsAutomationLeader(leaderNow);
      } catch {
        if (isMounted) setIsAutomationLeader(false);
      }
    };

    heartbeat();
    const timer = setInterval(heartbeat, LEADER_HEARTBEAT_MS);

    return () => {
      isMounted = false;
      clearInterval(timer);
    };
  }, [LEADER_HEARTBEAT_MS, LEADER_LOCK_DOC_ID, LEADER_LOCK_TTL_MS, shouldUseLeaderElection]);

  useEffect(() => {
    if (!isAutomationLeader || ambulanceSeededRef.current) return;
    ambulanceSeededRef.current = true;

    const list = [
      { id: "ambulance1", lat: 18.5204, lng: 73.8567 },
      { id: "ambulance2", lat: 18.535, lng: 73.85 },
      { id: "ambulance3", lat: 18.51, lng: 73.87 }
    ];

    const seedAmbulances = async () => {
      for (const amb of list) {
        const ref = doc(db, "ambulances", amb.id);
        const snap = await getDoc(ref);

        if (!snap.exists()) {
          await setDoc(ref, {
            lat: amb.lat,
            lng: amb.lng,
            status: "AVAILABLE"
          });
        }
      }
    };

    seedAmbulances();
  }, [isAutomationLeader]);

  useEffect(() => {
    if (!isAutomationLeader || signalsSeededRef.current) return;
    signalsSeededRef.current = true;

    const defaultSignals = [
      { id: "signal_model_colony", name: "Model Colony", lat: 18.5326, lng: 73.8412 },
      { id: "signal_shivajinagar", name: "Shivajinagar", lat: 18.5312, lng: 73.8504 },
      { id: "signal_swachha_gate", name: "Swargate", lat: 18.5019, lng: 73.8622 },
      { id: "signal_fatima_nagar", name: "Fatima Nagar", lat: 18.5036, lng: 73.9032 }
    ];

    const seedSignals = async () => {
      for (const signal of defaultSignals) {
        const signalRef = doc(db, "traffic_signals", signal.id);
        const signalSnap = await getDoc(signalRef);

        if (!signalSnap.exists()) {
          await setDoc(signalRef, {
            name: signal.name,
            lat: signal.lat,
            lng: signal.lng,
            state: "RED",
            online: true,
            overrideBy: null,
            overrideUntilMs: null,
            updatedAt: serverTimestamp()
          });
        }
      }
    };

    seedSignals();
  }, [isAutomationLeader]);

  const safeUpdate = async (ref, data) => {
    try {
      await updateDoc(ref, data);
      return true;
    } catch (e) {
      console.log("Firestore update error:", e);
      return false;
    }
  };

  const getAccidentEventMs = useCallback((acc) => {
    return (
      getTimestampMs(acc.timestamp) ||
      getTimestampMs(acc.createdAt) ||
      getTimestampMs(acc.reportedAt) ||
      0
    );
  }, []);

  const isStaleWaitingAccident = useCallback(
    (acc) => {
      if (getAccidentStatus(acc) !== "WAITING") return false;
      const eventMs = getAccidentEventMs(acc);
      if (!eventMs) return false;
      return Date.now() - eventMs > STALE_WAITING_MS;
    },
    [getAccidentEventMs, STALE_WAITING_MS]
  );

  const getNearestPriorityAmbulance = useCallback((signal) => {
    let best = null;

    ambulances.forEach((amb) => {
      const status = normalizeStatus(amb.status);
      if (status !== "ARRIVING" && status !== "PICKED_UP") return;

      const lat = localAmbulances[amb.id]?.lat ?? amb.lat;
      const lng = localAmbulances[amb.id]?.lng ?? amb.lng;
      if (lat == null || lng == null) return;

      const distance = getDistanceMeters(lat, lng, signal.lat, signal.lng);
      if (!best || distance < best.distance) {
        best = { ambulanceId: amb.id, distance };
      }
    });

    return best;
  }, [ambulances, localAmbulances]);

  const getRoute = async (slat, slng, elat, elng, options = {}) => {
    const { allowDirectFallback = false } = options;
    const start = normalizePoint(slat, slng);
    const end = normalizePoint(elat, elng);
    if (!start || !end) return [];

    const bases = [
      "https://router.project-osrm.org",
      "https://routing.openstreetmap.de/routed-car"
    ];

    const getNearestRoadPoint = async (base, lat, lng) => {
      try {
        const nearestUrl = `${base}/nearest/v1/driving/${lng},${lat}?number=1`;
        const nearestRes = await fetch(nearestUrl);
        if (!nearestRes.ok) return [lat, lng];
        const nearestData = await nearestRes.json();
        const loc = nearestData?.waypoints?.[0]?.location;
        if (!Array.isArray(loc) || loc.length < 2) return [lat, lng];
        return [loc[1], loc[0]];
      } catch {
        return [lat, lng];
      }
    };

    for (const base of bases) {
      try {
        const [sLat, sLng] = await getNearestRoadPoint(base, start.lat, start.lng);
        const [eLat, eLng] = await getNearestRoadPoint(base, end.lat, end.lng);

        const routeUrl = `${base}/route/v1/driving/${sLng},${sLat};${eLng},${eLat}?overview=full&geometries=geojson&alternatives=true&steps=false`;
        const res = await fetch(routeUrl);
        if (!res.ok) continue;

        const data = await res.json();
        if (!Array.isArray(data.routes) || data.routes.length === 0) continue;

        const bestRoute = data.routes.reduce((best, current) => {
          if (!best) return current;

          const currentDuration = current.duration ?? Infinity;
          const bestDuration = best.duration ?? Infinity;
          if (currentDuration !== bestDuration) {
            return currentDuration < bestDuration ? current : best;
          }

          return (current.distance ?? Infinity) < (best.distance ?? Infinity) ? current : best;
        }, null);

        const coords = bestRoute?.geometry?.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) continue;
        return coords.map((c) => [c[1], c[0]]);
      } catch {}
    }

    if (allowDirectFallback) {
      return [
        [start.lat, start.lng],
        [end.lat, end.lng]
      ];
    }

    return [];
  };

  const normalizeAngle = (angle) => ((angle % 360) + 360) % 360;

  const getAngle = useCallback(
    (lat1, lng1, lat2, lng2) => {
      const dy = lat2 - lat1;
      const dx = lng2 - lng1;

      let angle = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (angle < 0) angle += 360;

      return normalizeAngle(angle + AMBULANCE_HEADING_OFFSET_DEG);
    },
    [AMBULANCE_HEADING_OFFSET_DEG]
  );

  const normalizeRoute = useCallback(
    (route = []) =>
      route
        .map((point) => normalizePoint(point?.[0], point?.[1]))
        .filter(Boolean)
        .map((point) => [point.lat, point.lng]),
    []
  );

  const getRouteDistanceMeters = useCallback(
    (route = []) => {
      let total = 0;
      for (let i = 0; i < route.length - 1; i++) {
        total += getDistanceMeters(route[i][0], route[i][1], route[i + 1][0], route[i + 1][1]);
      }
      return total;
    },
    []
  );

  const getTripSnapshot = useCallback(
    (amb, nowMs = Date.now()) => {
      const fallbackPoint = normalizePoint(amb?.lat, amb?.lng);
      const trip = amb?.trip;
      const route = normalizeRoute(trip?.route);
      const startedAtMs = toFiniteNumber(trip?.startedAtMs);
      const endsAtMs = toFiniteNumber(trip?.endsAtMs);

      if (!trip || route.length < 2 || startedAtMs == null || endsAtMs == null || endsAtMs <= startedAtMs) {
        return fallbackPoint
          ? { lat: fallbackPoint.lat, lng: fallbackPoint.lng, angle: amb?.headingAngle ?? 0, active: false }
          : null;
      }

      const totalDistance = getRouteDistanceMeters(route);
      if (!(totalDistance > 0)) {
        const last = route[route.length - 1];
        return { lat: last[0], lng: last[1], angle: amb?.headingAngle ?? 0, active: false };
      }

      const clampedProgress = Math.max(0, Math.min(1, (nowMs - startedAtMs) / (endsAtMs - startedAtMs)));
      const targetDistance = totalDistance * clampedProgress;
      let traveled = 0;

      for (let i = 0; i < route.length - 1; i++) {
        const start = route[i];
        const end = route[i + 1];
        const segmentDistance = getDistanceMeters(start[0], start[1], end[0], end[1]);
        const nextTraveled = traveled + segmentDistance;

        if (targetDistance <= nextTraveled || i === route.length - 2) {
          const remaining = Math.max(0, targetDistance - traveled);
          const t = segmentDistance > 0 ? Math.min(1, remaining / segmentDistance) : 1;
          const lat = start[0] + (end[0] - start[0]) * t;
          const lng = start[1] + (end[1] - start[1]) * t;
          const lookAheadIndex = Math.min(i + 4, route.length - 1);
          const lookAhead = route[lookAheadIndex];

          return {
            lat,
            lng,
            angle: getAngle(start[0], start[1], lookAhead[0], lookAhead[1]),
            active: clampedProgress < 1,
            completed: clampedProgress >= 1,
            route
          };
        }

        traveled = nextTraveled;
      }

      const last = route[route.length - 1];
      return { lat: last[0], lng: last[1], angle: amb?.headingAngle ?? 0, active: false, completed: true, route };
    },
    [getAngle, getRouteDistanceMeters, normalizeRoute]
  );

  const startAmbulanceTrip = useCallback(
    async (amb, route, metadata = {}) => {
      const normalizedRoute = normalizeRoute(route);
      if (normalizedRoute.length < 2) return false;

      const totalDistance = getRouteDistanceMeters(normalizedRoute);
      if (!(totalDistance > 0)) return false;

      const startedAtMs = Date.now();
      const durationMs = Math.max(1000, (totalDistance / 18) * 1000);
      const endsAtMs = startedAtMs + durationMs;
      const first = normalizedRoute[0];
      const lookAhead = normalizedRoute[Math.min(4, normalizedRoute.length - 1)];
      const last = normalizedRoute[normalizedRoute.length - 1];

      setMoving(true);
      setMovingAmbulanceId(amb.id);
      movingAmbulanceIdRef.current = amb.id;

      const updated = await safeUpdate(doc(db, "ambulances", amb.id), {
        lat: first[0],
        lng: first[1],
        headingAngle: getAngle(first[0], first[1], lookAhead[0], lookAhead[1]),
        trip: {
          route: normalizedRoute,
          startedAtMs,
          endsAtMs,
          incidentId: metadata.incidentId ?? null,
          phase: metadata.phase ?? null,
          destinationLat: last[0],
          destinationLng: last[1]
        }
      });

      if (!updated) {
        setMoving(false);
        setMovingAmbulanceId(null);
        movingAmbulanceIdRef.current = null;
      }

      return updated;
    },
    [getAngle, getRouteDistanceMeters, normalizeRoute]
  );

  useEffect(() => {
    if (!isAutomationLeader) return;

    const dispatchAmbulance = async () => {
      const inProgressStatuses = new Set(["DISPATCHED", "ARRIVING", "PICKED_UP"]);
      const hasInProgressIncident = accidents.some((acc) =>
        inProgressStatuses.has(getAccidentStatus(acc))
      );

      // Single-incident mode: do not dispatch a new accident while one is active.
      if (hasInProgressIncident) return;

      const waitingUnassigned = accidents
        .filter((acc) => {
          if (isStaleWaitingAccident(acc)) return false;
          if (getAccidentStatus(acc) !== "WAITING") return false;

          const assignedAmbulanceId = getAssignedAmbulanceId(acc);
          const hasValidAssignedAmbulance =
            assignedAmbulanceId.length > 0 &&
            ambulances.some((a) => a.id === assignedAmbulanceId);
          return !hasValidAssignedAmbulance;
        })
        .sort((a, b) => getAccidentEventMs(b) - getAccidentEventMs(a));

      const targetAccident = waitingUnassigned[0];
      if (!targetAccident) return;
      const accidentPoint = normalizePoint(targetAccident.lat, targetAccident.lng);
      if (!accidentPoint) {
        pushAlert("error", `Invalid coordinates for accident ${targetAccident.id}.`);
        return;
      }

      const candidates = ambulances.filter(
        (amb) => normalizeStatus(amb.status) === "AVAILABLE" && normalizePoint(amb.lat, amb.lng)
      );
      if (candidates.length === 0) return;

      const scored = await Promise.all(
        candidates.map(async (amb) => {
          const ambulancePoint = normalizePoint(amb.lat, amb.lng);
          return {
            amb,
            travelTime: ambulancePoint
              ? await getTravelTimeSeconds(
                  ambulancePoint.lat,
                  ambulancePoint.lng,
                  accidentPoint.lat,
                  accidentPoint.lng
                )
              : Infinity
          };
        })
      );

      scored.sort((a, b) => a.travelTime - b.travelTime);
      const bestAmb = scored[0]?.amb;
      if (!bestAmb) return;

      const dispatchStartLat = localAmbulances[bestAmb.id]?.lat ?? bestAmb.lat;
      const dispatchStartLng = localAmbulances[bestAmb.id]?.lng ?? bestAmb.lng;

      const accidentUpdated = await safeUpdate(doc(db, "accidents", targetAccident.id), {
        status: "DISPATCHED",
        ambulanceId: bestAmb.id
      });

      const ambulanceUpdated = await safeUpdate(doc(db, "ambulances", bestAmb.id), {
        status: "ARRIVING",
        lastStopLat: dispatchStartLat,
        lastStopLng: dispatchStartLng
      });

      if (!accidentUpdated || !ambulanceUpdated) {
        console.log("Dispatch write failed for accident:", targetAccident.id);
      }
    };

    dispatchAmbulance();
  }, [
    accidents,
    ambulances,
    getAccidentEventMs,
    isAutomationLeader,
    isStaleWaitingAccident,
    localAmbulances,
    pushAlert
  ]);

  useEffect(() => {
    if (!isAutomationLeader) return;

    const reconcileAmbulanceStates = async () => {
      const activeAssignmentStatuses = new Set(["DISPATCHED", "ARRIVING", "PICKED_UP"]);
      const activeAssignedAmbulanceIds = new Set(
        accidents
          .filter(
            (acc) =>
              activeAssignmentStatuses.has(getAccidentStatus(acc)) &&
              getAssignedAmbulanceId(acc).length > 0
          )
          .map((acc) => getAssignedAmbulanceId(acc))
      );

      for (const amb of ambulances) {
        const ambStatus = normalizeStatus(amb.status);
        if (ambStatus !== "ARRIVING") continue;
        if (activeAssignedAmbulanceIds.has(amb.id)) continue;

        await safeUpdate(doc(db, "ambulances", amb.id), { status: "AVAILABLE" });
      }
    };

    reconcileAmbulanceStates();
  }, [accidents, ambulances, isAutomationLeader]);

  useEffect(() => {
    if (!isAutomationLeader) return;

    const run = async () => {
      for (const acc of accidents) {
        const assignedAmbulanceId = getAssignedAmbulanceId(acc);
        if (!assignedAmbulanceId) continue;

        const amb = ambulances.find((a) => a.id === assignedAmbulanceId);
        if (!amb) continue;

        const accStatus = getAccidentStatus(acc);
        const trip = amb.trip;
        const tripEndsAtMs = toFiniteNumber(trip?.endsAtMs);
        const tripIncidentId = trip?.incidentId ?? null;
        const tripPhase = trip?.phase ?? null;
        const tripCompleted = tripEndsAtMs != null && Date.now() >= tripEndsAtMs;

        if (isUserCancelledStatus(accStatus)) {
          if (cancelHandledRef.current.has(acc.id)) continue;

          if (tripPhase === "RETURN_TO_BASE" && tripIncidentId === acc.id && !tripCompleted) {
            return;
          }

          const currentLat = localAmbulances[amb.id]?.lat ?? amb.lat;
          const currentLng = localAmbulances[amb.id]?.lng ?? amb.lng;
          const targetLat = amb.lastStopLat ?? currentLat;
          const targetLng = amb.lastStopLng ?? currentLng;

          if (tripPhase === "RETURN_TO_BASE" && tripIncidentId === acc.id && tripCompleted) {
            await safeUpdate(doc(db, "ambulances", amb.id), {
              status: "AVAILABLE",
              lastStopLat: targetLat,
              lastStopLng: targetLng,
              lat: targetLat,
              lng: targetLng,
              trip: null
            });

            cancelHandledRef.current.add(acc.id);
            setRoutes((prev) => {
              const next = { ...prev };
              delete next[acc.id];
              return next;
            });
            setHiddenAccidentSpots((prev) => new Set(prev).add(acc.id));

            setTimeout(() => {
              deleteDoc(doc(db, "accidents", acc.id));
            }, 1000);
            return;
          }

          if (getDistanceMeters(currentLat, currentLng, targetLat, targetLng) > 20) {
            const backRoute = await getRoute(currentLat, currentLng, targetLat, targetLng, {
              allowDirectFallback: false
            });
            if (backRoute.length >= 2) {
              const returnStarted = await startAmbulanceTrip(amb, backRoute, {
                incidentId: acc.id,
                phase: "RETURN_TO_BASE"
              });
              if (returnStarted) return;
            }
          }

          await safeUpdate(doc(db, "ambulances", amb.id), {
            status: "AVAILABLE",
            lastStopLat: targetLat,
            lastStopLng: targetLng,
            lat: targetLat,
            lng: targetLng,
            trip: null
          });

          cancelHandledRef.current.add(acc.id);
          setRoutes((prev) => {
            const next = { ...prev };
            delete next[acc.id];
            return next;
          });
          setHiddenAccidentSpots((prev) => new Set(prev).add(acc.id));

          setTimeout(() => {
            deleteDoc(doc(db, "accidents", acc.id));
          }, 1000);
          return;
        }

        if (accStatus === "DISPATCHED") {
          await safeUpdate(doc(db, "accidents", acc.id), { status: "ARRIVING" });
          return;
        }

        if (accStatus === "WAITING" && assignedAmbulanceId) {
          // Recover from partial write state where ambulanceId is assigned but status wasn't promoted.
          await safeUpdate(doc(db, "accidents", acc.id), { status: "DISPATCHED" });
          return;
        }

        if (accStatus === "ARRIVING") {
          if (tripPhase === "TO_ACCIDENT" && tripIncidentId === acc.id && !tripCompleted) {
            return;
          }

          if (tripPhase === "TO_ACCIDENT" && tripIncidentId === acc.id && tripCompleted) {
            await safeUpdate(doc(db, "ambulances", amb.id), {
              lat: acc.lat,
              lng: acc.lng,
              trip: null
            });
            await safeUpdate(doc(db, "accidents", acc.id), { status: "PICKED_UP" });
            setHiddenAccidentSpots((prev) => new Set(prev).add(acc.id));
            return;
          }

          const currentPoint = normalizePoint(
            localAmbulances[amb.id]?.lat ?? amb.lat,
            localAmbulances[amb.id]?.lng ?? amb.lng
          );
          const accidentPoint = normalizePoint(acc.lat, acc.lng);
          if (!currentPoint || !accidentPoint) {
            pushAlert("error", `Invalid route coordinates for accident ${acc.id}.`);
            return;
          }

          const route = await getRoute(currentPoint.lat, currentPoint.lng, accidentPoint.lat, accidentPoint.lng, {
            allowDirectFallback: true
          });
          if (route.length < 2) {
            pushAlert("warning", `Route unavailable to accident ${acc.id}. Retrying...`);
            return;
          }

          setRoutes((r) => ({ ...r, [acc.id]: route }));
          await startAmbulanceTrip(amb, route, {
            incidentId: acc.id,
            phase: "TO_ACCIDENT"
          });
          return;
        }

        if (accStatus === "PICKED_UP") {
          setHiddenAccidentSpots((prev) => new Set(prev).add(acc.id));
          const destinationHospital = getNearestHospital(
            localAmbulances[amb.id]?.lat ?? amb.lat,
            localAmbulances[amb.id]?.lng ?? amb.lng
          );
          const destinationLat = trip?.destinationLat ?? destinationHospital?.lat ?? DEFAULT_HOSPITAL_LAT;
          const destinationLng = trip?.destinationLng ?? destinationHospital?.lng ?? DEFAULT_HOSPITAL_LNG;

          if (tripPhase === "TO_HOSPITAL" && tripIncidentId === acc.id && !tripCompleted) {
            return;
          }

          if (tripPhase === "TO_HOSPITAL" && tripIncidentId === acc.id && tripCompleted) {
            await safeUpdate(doc(db, "ambulances", amb.id), {
              status: "AVAILABLE",
              lat: destinationLat,
              lng: destinationLng,
              trip: null
            });
            await safeUpdate(doc(db, "accidents", acc.id), { status: "COMPLETED" });

            setTimeout(() => {
              deleteDoc(doc(db, "accidents", acc.id));
            }, 2000);

            setRoutes({});
            return;
          }

          const currentLat = localAmbulances[amb.id]?.lat ?? amb.lat;
          const currentLng = localAmbulances[amb.id]?.lng ?? amb.lng;

          const route = await getRoute(currentLat, currentLng, destinationLat, destinationLng, {
            allowDirectFallback: true
          });
          if (route.length < 2) {
            pushAlert("warning", `Route unavailable to hospital for ${acc.id}. Retrying...`);
            return;
          }
          setRoutes((r) => ({ ...r, [acc.id]: route }));
          await startAmbulanceTrip(amb, route, {
            incidentId: acc.id,
            phase: "TO_HOSPITAL"
          });
          return;
        }
      }
    };

    run();
  }, [accidents, ambulances, getNearestHospital, isAutomationLeader, localAmbulances, pushAlert, startAmbulanceTrip]);

  useEffect(() => {
    const unsubAcc = onSnapshot(collection(db, "accidents"), (snap) => {
      setAccidents(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    });

    const unsubAmb = onSnapshot(collection(db, "ambulances"), (snap) => {
      setAmbulances(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    });

    const unsubHospitals = onSnapshot(collection(db, "hospitals"), (snap) => {
      setHospitals(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    });

    const unsubSignals = onSnapshot(collection(db, "traffic_signals"), (snap) => {
      setTrafficSignals(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    });

    return () => {
      unsubAcc();
      unsubAmb();
      unsubHospitals();
      unsubSignals();
    };
  }, []);

  useEffect(() => {
    const syncLiveAmbulances = () => {
      const nowMs = Date.now();

      setLocalAmbulances(() => {
        const next = {};
        ambulances.forEach((amb) => {
          const snapshot = getTripSnapshot(amb, nowMs);
          if (!snapshot) return;

          next[amb.id] = {
            lat: snapshot.lat,
            lng: snapshot.lng,
            angle: snapshot.angle
          };
        });
        return next;
      });

      const activeTrip = ambulances.find((amb) => getTripSnapshot(amb, nowMs)?.active);
      setMoving(Boolean(activeTrip));
      setMovingAmbulanceId(activeTrip?.id ?? null);
      movingAmbulanceIdRef.current = activeTrip?.id ?? null;
    };

    syncLiveAmbulances();
    const timer = setInterval(syncLiveAmbulances, 250);
    return () => clearInterval(timer);
  }, [ambulances, getTripSnapshot]);

  useEffect(() => {
    if (!isAutomationLeader) return;

    const processTrafficSignals = async () => {
      const now = Date.now();

      for (const signal of trafficSignals) {
        if (signal.lat == null || signal.lng == null) continue;
        if (signal.online === false) continue;

        const nearest = getNearestPriorityAmbulance(signal);
        const signalState = normalizeStatus(signal.state || "RED");
        const isNear = nearest && nearest.distance <= SIGNAL_RADIUS_METERS;
        const isOverrideExpired =
          typeof signal.overrideUntilMs === "number" && signal.overrideUntilMs <= now;
        const lastCommandAt = signalCooldownRef.current[signal.id] ?? 0;
        const canSendCommand = now - lastCommandAt >= SIGNAL_COMMAND_COOLDOWN_MS;

        if (isNear && canSendCommand) {
          if (signalState !== "GREEN" || signal.overrideBy !== nearest.ambulanceId || isOverrideExpired) {
            signalCooldownRef.current[signal.id] = now;

            await addDoc(collection(db, "traffic_commands"), {
              signalId: signal.id,
              signalName: signal.name ?? signal.id,
              ambulanceId: nearest.ambulanceId,
              command: "SET_GREEN",
              reason: "AMBULANCE_NEARBY",
              distanceMeters: Math.round(nearest.distance),
              ttlSeconds: SIGNAL_OVERRIDE_SECONDS,
              createdAt: serverTimestamp()
            });

            await safeUpdate(doc(db, "traffic_signals", signal.id), {
              state: "GREEN",
              overrideBy: nearest.ambulanceId,
              overrideUntilMs: now + SIGNAL_OVERRIDE_SECONDS * 1000,
              updatedAt: serverTimestamp()
            });
          }
          continue;
        }

        if ((signalState === "GREEN" && !isNear) || (signalState === "GREEN" && isOverrideExpired)) {
          if (!canSendCommand) continue;
          signalCooldownRef.current[signal.id] = now;

          await addDoc(collection(db, "traffic_commands"), {
            signalId: signal.id,
            signalName: signal.name ?? signal.id,
            ambulanceId: signal.overrideBy ?? null,
            command: "SET_RED",
            reason: isOverrideExpired ? "OVERRIDE_EXPIRED" : "NO_AMBULANCE_NEARBY",
            createdAt: serverTimestamp()
          });

          await safeUpdate(doc(db, "traffic_signals", signal.id), {
            state: "RED",
            overrideBy: null,
            overrideUntilMs: null,
            updatedAt: serverTimestamp()
          });
        }
      }
    };

    processTrafficSignals();
  }, [trafficSignals, ambulances, localAmbulances, getNearestPriorityAmbulance, isAutomationLeader]);

  useEffect(() => {
    if (!isAutomationLeader) return;

    const cleanupStaleAccidents = async () => {
      for (const acc of accidents) {
        if (!isStaleWaitingAccident(acc)) continue;
        if (staleCleanupRef.current.has(acc.id)) continue;

        staleCleanupRef.current.add(acc.id);
        const cancelled = await safeUpdate(doc(db, "accidents", acc.id), {
          status: "CANCELLED",
          cancelledReason: "STALE_WAITING_TIMEOUT"
        });

        if (cancelled) {
          pushAlert("warning", `Auto-cancelled stale waiting accident: ${acc.id}`);

          if (!staleDeleteScheduledRef.current.has(acc.id)) {
            staleDeleteScheduledRef.current.add(acc.id);
            setTimeout(async () => {
              await deleteDoc(doc(db, "accidents", acc.id));
              staleDeleteScheduledRef.current.delete(acc.id);
              staleCleanupRef.current.delete(acc.id);
            }, 5000);
          }
        }
      }
    };

    cleanupStaleAccidents();
  }, [accidents, isAutomationLeader, isStaleWaitingAccident, pushAlert]);

  useEffect(() => {
    accidents.forEach((acc) => {
      if (getAccidentStatus(acc) !== "COMPLETED") return;
      if (completedAccidentsRef.current.has(acc.id)) return;
      completedAccidentsRef.current.add(acc.id);
      setCompletedToday((count) => count + 1);
      pushAudit("incident", `Incident completed: ${acc.id}`);
    });
  }, [accidents, pushAudit]);

  useEffect(() => {
    accidentsRef.current = accidents;
  }, [accidents]);

  useEffect(() => {
    const prev = prevAccidentsMapRef.current;
    const next = new Map(accidents.map((a) => [a.id, a]));

    accidents.forEach((acc) => {
      const prevAcc = prev.get(acc.id);
      const currStatus = getAccidentStatus(acc);
      if (!prevAcc) {
        pushAudit("incident", `Incident detected: ${acc.id} (${currStatus || "UNKNOWN"})`);
        return;
      }
      const prevStatus = getAccidentStatus(prevAcc);
      if (prevStatus !== currStatus) {
        pushAudit("incident", `Incident ${acc.id}: ${prevStatus || "UNKNOWN"} -> ${currStatus || "UNKNOWN"}`);
      }
    });

    prev.forEach((_, id) => {
      if (!next.has(id)) {
        pushAudit("incident", `Incident closed/removed: ${id}`);
      }
    });

    prevAccidentsMapRef.current = next;
  }, [accidents, pushAudit]);

  useEffect(() => {
    const prev = prevAmbulancesMapRef.current;
    const next = new Map(ambulances.map((a) => [a.id, a]));

    ambulances.forEach((amb) => {
      const prevAmb = prev.get(amb.id);
      const currStatus = normalizeStatus(amb.status);
      if (!prevAmb) {
        pushAudit("fleet", `Ambulance online: ${amb.id} (${currStatus || "UNKNOWN"})`);
        return;
      }
      const prevStatus = normalizeStatus(prevAmb.status);
      if (prevStatus !== currStatus) {
        pushAudit("fleet", `Ambulance ${amb.id}: ${prevStatus || "UNKNOWN"} -> ${currStatus || "UNKNOWN"}`);
      }
    });

    prevAmbulancesMapRef.current = next;
  }, [ambulances, pushAudit]);

  useEffect(() => {
    setHiddenAccidentSpots((prev) => {
      const activeIds = new Set(accidents.map((a) => a.id));
      return new Set([...prev].filter((id) => activeIds.has(id)));
    });

    const activeIds = new Set(accidents.map((a) => a.id));
    staleCleanupRef.current.forEach((id) => {
      if (!activeIds.has(id)) staleCleanupRef.current.delete(id);
    });
    staleDeleteScheduledRef.current.forEach((id) => {
      if (!activeIds.has(id)) staleDeleteScheduledRef.current.delete(id);
    });
    cancelHandledRef.current.forEach((id) => {
      if (!activeIds.has(id)) cancelHandledRef.current.delete(id);
    });
  }, [accidents]);

  useEffect(() => {
    if (seenAccidentIdsRef.current.size === 0) {
      seenAccidentIdsRef.current = new Set(accidents.map((a) => a.id));
      return;
    }

    accidents.forEach((acc) => {
      if (seenAccidentIdsRef.current.has(acc.id)) return;
      seenAccidentIdsRef.current.add(acc.id);
      pushAlert("info", `New accident reported: ${acc.id}`);
    });
  }, [accidents, pushAlert]);

  useEffect(() => {
    const waitingCount = accidents.filter(
      (a) => getAccidentStatus(a) === "WAITING" && !isStaleWaitingAccident(a)
    ).length;
    const hasAvailable = ambulances.some((a) => normalizeStatus(a.status) === "AVAILABLE");
    const shouldAlert = waitingCount > 0 && !hasAvailable;

    if (shouldAlert && !noAmbulanceAlertRef.current) {
      pushAlert("warning", "No ambulance available for waiting accidents.");
    }
    noAmbulanceAlertRef.current = shouldAlert;
  }, [accidents, ambulances, pushAlert, isStaleWaitingAccident]);

  useEffect(() => {
    const offlineNow = new Set(
      trafficSignals.filter((s) => s.online === false).map((s) => s.id)
    );

    offlineNow.forEach((id) => {
      if (offlineSignalsRef.current.has(id)) return;
      const signal = trafficSignals.find((s) => s.id === id);
      pushAlert("warning", `Traffic signal offline: ${signal?.name ?? id}`);
    });

    offlineSignalsRef.current = offlineNow;
  }, [trafficSignals, pushAlert]);

  useEffect(() => {
    if (alerts.length === 0) return;

    const timer = setInterval(() => {
      const cutoff = Date.now() - 15000;
      setAlerts((prev) => prev.filter((a) => a.ts >= cutoff));
    }, 3000);

    return () => clearInterval(timer);
  }, [alerts.length]);

  const center = [primaryHospital.lat, primaryHospital.lng];
  const currentAccident = accidents.find((a) => a.id === "current_accident");
  const bloodCandidates = (currentAccident ? [currentAccident] : accidents).filter((a) => {
    const status = getAccidentStatus(a);
    return status === "WAITING" || status === "DISPATCHED" || status === "ARRIVING";
  });
  const bloodGroupSource = [...bloodCandidates]
    .sort((a, b) => {
      const aTs = getTimestampMs(a.createdAt) || getTimestampMs(a.reportedAt) || getTimestampMs(a.timestamp);
      const bTs = getTimestampMs(b.createdAt) || getTimestampMs(b.reportedAt) || getTimestampMs(b.timestamp);
      return bTs - aTs;
    })
    .slice(0, 1);
  const hospitalDecisionCase = useMemo(() => {
    const priority = {
      PICKED_UP: 4,
      ARRIVING: 3,
      DISPATCHED: 2,
      WAITING: 1
    };

    return [...accidents]
      .filter((acc) => {
        const status = getAccidentStatus(acc);
        return priority[status] && getAssignedAmbulanceId(acc);
      })
      .sort((a, b) => {
        const statusDiff = (priority[getAccidentStatus(b)] ?? 0) - (priority[getAccidentStatus(a)] ?? 0);
        if (statusDiff !== 0) return statusDiff;

        const aTs = getTimestampMs(a.createdAt) || getTimestampMs(a.reportedAt) || getTimestampMs(a.timestamp);
        const bTs = getTimestampMs(b.createdAt) || getTimestampMs(b.reportedAt) || getTimestampMs(b.timestamp);
        return bTs - aTs;
      })[0] ?? null;
  }, [accidents]);
  const hospitalDecisionData = useMemo(() => {
    if (!hospitalDecisionCase) return null;

    const assignedAmbulanceId = getAssignedAmbulanceId(hospitalDecisionCase);
    const assignedAmbulance = ambulances.find((amb) => amb.id === assignedAmbulanceId);
    const ambulancePoint = assignedAmbulance
      ? normalizePoint(
          localAmbulances[assignedAmbulance.id]?.lat ?? assignedAmbulance.lat,
          localAmbulances[assignedAmbulance.id]?.lng ?? assignedAmbulance.lng
        )
      : null;
    const victimBloodGroup = normalizeStatus(getBloodGroup(hospitalDecisionCase));

    const rankedHospitals = ambulancePoint
      ? hospitalRows
          .map((hospital) => {
            const bloodGroups = getHospitalBloodGroups(hospital);
            const specialists = getHospitalSpecialists(hospital);
            const doctors = getHospitalDoctors(hospital);
            const matchesBloodGroup = victimBloodGroup
              ? bloodGroups.some((group) => normalizeStatus(group).includes(victimBloodGroup))
              : false;

            return {
              ...hospital,
              bloodGroups,
              specialists,
              doctors,
              matchesBloodGroup,
              distanceMeters: getDistanceMeters(
                ambulancePoint.lat,
                ambulancePoint.lng,
                hospital.lat,
                hospital.lng
              )
            };
          })
          .sort((a, b) => a.distanceMeters - b.distanceMeters)
      : [];

    return {
      incident: hospitalDecisionCase,
      assignedAmbulance,
      ambulancePoint,
      victimBloodGroup,
      rankedHospitals
    };
  }, [ambulances, hospitalDecisionCase, hospitalRows, localAmbulances]);
  const activeIncidents = accidents.filter((a) => {
    const status = getAccidentStatus(a);
    return status !== "COMPLETED" && status !== "CANCELLED";
  });
  const availableAmbulances = ambulances.filter((a) => normalizeStatus(a.status) === "AVAILABLE");
  const busyAmbulances = ambulances.length - availableAmbulances.length;

  const avgEtaMinutes = useMemo(() => {
    const etaValues = activeIncidents
      .map((acc) => {
        const assignedAmbulanceId = getAssignedAmbulanceId(acc);
        if (!assignedAmbulanceId) return null;
        const amb = ambulances.find((a) => a.id === assignedAmbulanceId);
        if (!amb) return null;

        const currentLat = localAmbulances[amb.id]?.lat ?? amb.lat;
        const currentLng = localAmbulances[amb.id]?.lng ?? amb.lng;
        if (currentLat == null || currentLng == null) return null;

        const distanceMeters = getDistanceMeters(currentLat, currentLng, acc.lat, acc.lng);
        return getEtaMinutesFromDistance(distanceMeters);
      })
      .filter((eta) => Number.isFinite(eta));

    if (etaValues.length === 0) return 0;
    return etaValues.reduce((sum, eta) => sum + eta, 0) / etaValues.length;
  }, [activeIncidents, ambulances, localAmbulances]);

  const signalRows = useMemo(() => {
    return trafficSignals
      .map((signal) => {
        const nearest = getNearestPriorityAmbulance(signal);
        return {
          ...signal,
          nearestAmbulanceId: nearest?.ambulanceId ?? null,
          nearestDistanceMeters: nearest?.distance ?? null
        };
      })
      .sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id));
  }, [trafficSignals, getNearestPriorityAmbulance]);

  const onlineSignals = signalRows.filter((s) => s.online !== false).length;

  const incidentQueue = useMemo(() => {
    const statusRank = {
      WAITING: 4,
      DISPATCHED: 3,
      ARRIVING: 2,
      PICKED_UP: 1
    };

    return accidents
      .filter((acc) => {
        const st = getAccidentStatus(acc);
        return st !== "COMPLETED" && st !== "CANCELLED";
      })
      .map((acc) => {
        const st = getAccidentStatus(acc);
        const eventMs =
          getTimestampMs(acc.timestamp) ||
          getTimestampMs(acc.createdAt) ||
          getTimestampMs(acc.reportedAt) ||
          Date.now();
        const ageMin = Math.max(0, (Date.now() - eventMs) / 60000);
        const assigned = ambulances.find((a) => a.id === getAssignedAmbulanceId(acc));

        let etaMin = null;
        if (assigned) {
          const lat = localAmbulances[assigned.id]?.lat ?? assigned.lat;
          const lng = localAmbulances[assigned.id]?.lng ?? assigned.lng;
          if (lat != null && lng != null && acc.lat != null && acc.lng != null) {
            etaMin = getEtaMinutesFromDistance(getDistanceMeters(lat, lng, acc.lat, acc.lng));
          }
        }

        return {
          ...acc,
          queuePriority: statusRank[st] ?? 0,
          ageMin,
          etaMin
        };
      })
      .sort((a, b) => {
        if (b.queuePriority !== a.queuePriority) return b.queuePriority - a.queuePriority;
        return b.ageMin - a.ageMin;
      });
  }, [accidents, ambulances, localAmbulances]);

  const filteredIncidentQueue = useMemo(() => {
    const query = incidentSearchTerm.trim().toLowerCase();

    return incidentQueue.filter((inc) => {
      const status = getAccidentStatus(inc);
      if (incidentStatusFilter !== "ALL" && status !== incidentStatusFilter) {
        return false;
      }

      if (!query) return true;

      const victimName = getVictimName(inc).toLowerCase();
      const id = String(inc.id ?? "").toLowerCase();
      const ambulanceId = getAssignedAmbulanceId(inc).toLowerCase();

      return victimName.includes(query) || id.includes(query) || ambulanceId.includes(query);
    });
  }, [incidentQueue, incidentSearchTerm, incidentStatusFilter]);

  const autoFitPoints = useMemo(() => {
    const points =
      hospitalRows.length > 0
        ? hospitalRows.map((hospital) => [hospital.lat, hospital.lng])
        : [[DEFAULT_HOSPITAL_LAT, DEFAULT_HOSPITAL_LNG]];

    activeIncidents.forEach((acc) => {
      if (acc.lat != null && acc.lng != null) points.push([acc.lat, acc.lng]);
    });

    ambulances.forEach((amb) => {
      const lat = localAmbulances[amb.id]?.lat ?? amb.lat;
      const lng = localAmbulances[amb.id]?.lng ?? amb.lng;
      if (lat != null && lng != null) points.push([lat, lng]);
    });

    trafficSignals.forEach((signal) => {
      if (signal.lat != null && signal.lng != null) points.push([signal.lat, signal.lng]);
    });

    return points;
  }, [activeIncidents, ambulances, DEFAULT_HOSPITAL_LAT, DEFAULT_HOSPITAL_LNG, hospitalRows, localAmbulances, trafficSignals]);

  const getAmbulanceUiStatus = useCallback((amb) => {
    const backendStatus = normalizeStatus(amb.status) || "UNKNOWN";
    const local = localAmbulances[amb.id];
    if (!local) return backendStatus;

    if (movingAmbulanceIdRef.current === amb.id) {
      return backendStatus === "AVAILABLE" ? "MOVING" : backendStatus;
    }

    if (amb.lat != null && amb.lng != null) {
      const drift = getDistanceMeters(local.lat, local.lng, amb.lat, amb.lng);
      if (drift > 25 && backendStatus === "AVAILABLE") return "MOVING";
    }

    return backendStatus;
  }, [localAmbulances]);

  const renderMap = (height, keyName) => (
    <MapContainer key={keyName} center={center} zoom={13} style={{ height, width: "100%" }}>
      <AutoFitBounds points={autoFitPoints} enabled={!moving} />
      <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />

      {showAccidentLayer &&
        accidents.map((a) => {
          const status = getAccidentStatus(a);
          if (!hiddenAccidentSpots.has(a.id) && (status === "WAITING" || status === "ARRIVING")) {
            return <Marker key={a.id} position={[a.lat, a.lng]} icon={crashIcon} />;
          }
          return null;
        })}

      {hospitalRows.map((hospital) => (
        <Marker key={hospital.id} position={[hospital.lat, hospital.lng]} icon={hospitalIcon} />
      ))}

      {showSignalLayer &&
        signalRows.map((signal) => {
          if (signal.lat == null || signal.lng == null) return null;
          return (
            <Marker
              key={signal.id}
              position={[signal.lat, signal.lng]}
              icon={trafficSignalIcon(signal.state || "RED")}
            />
          );
        })}

      {showAmbulanceLayer &&
        ambulances.map((a) => {
          const local = localAmbulances[a.id];
          const lat = local?.lat ?? a.lat;
          const lng = local?.lng ?? a.lng;
          const angle = local?.angle ?? 0;
          const uiStatus = getAmbulanceUiStatus(a);

          return (
            <Marker
              key={a.id}
              position={[lat, lng]}
              icon={ambulanceIcon(angle, uiStatus)}
            />
          );
        })}

      {showRouteLayer &&
        Object.values(routes).map((r, i) => (
          <Polyline
            key={i}
            positions={r}
            pathOptions={{
              color: "#ff0000",
              weight: 6,
              opacity: 0.85
            }}
          />
        ))}
    </MapContainer>
  );

  return (
    <div
      style={{
        padding: 20,
        minHeight: "100vh",
        backgroundColor: "#e9f4ff",
        backgroundImage:
          "radial-gradient(circle at 8% 18%, rgba(37,99,235,0.24) 0, rgba(37,99,235,0) 34%), radial-gradient(circle at 90% 4%, rgba(16,185,129,0.2) 0, rgba(16,185,129,0) 30%), radial-gradient(circle at 48% 105%, rgba(14,165,233,0.14) 0, rgba(14,165,233,0) 40%), linear-gradient(160deg, #f8fcff 0%, #edf6ff 48%, #e5f2ff 100%)"
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <h1 style={{ margin: 0 }}>COMMAND CENTER PRO</h1>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <a
            href={hospitalDashboardUrl}
            style={{
              background: "#0f172a",
              color: "#ffffff",
              textDecoration: "none",
              borderRadius: 8,
              padding: "10px 12px",
              fontWeight: 600,
              alignSelf: "center"
            }}
          >
            Open Hospital Interface
          </a>
        </div>
      </div>
      <div style={{ position: "fixed", top: 16, right: 16, zIndex: 2000, width: 300 }}>
        {alerts.slice(0, 3).map((alert) => {
          const style = getAlertStyle(alert.type);
          return (
            <div
              key={`toast-${alert.id}`}
              style={{
                background: style.bg,
                border: `1px solid ${style.border}`,
                color: style.text,
                borderRadius: 10,
                padding: "8px 10px",
                marginBottom: 8,
                boxShadow: "0 8px 20px rgba(0,0,0,0.08)"
              }}
            >
              <div style={{ fontSize: 11, fontWeight: 700 }}>{alert.type.toUpperCase()}</div>
              <div style={{ fontSize: 13 }}>{alert.message}</div>
            </div>
          );
        })}
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))",
          gap: 12,
          marginBottom: 20
        }}
      >
        <div style={{ background: "#ecfeff", border: "1px solid #a5f3fc", borderRadius: 10, padding: 12 }}>
          <div style={{ fontSize: 12, color: "#155e75" }}>ACTIVE INCIDENTS</div>
          <div style={{ fontSize: 28, fontWeight: 700 }}>{activeIncidents.length}</div>
        </div>
        <div style={{ background: "#ecfdf5", border: "1px solid #86efac", borderRadius: 10, padding: 12 }}>
          <div style={{ fontSize: 12, color: "#166534" }}>AVAILABLE AMBULANCES</div>
          <div style={{ fontSize: 28, fontWeight: 700 }}>{availableAmbulances.length}</div>
        </div>
        <div style={{ background: "#fff7ed", border: "1px solid #fdba74", borderRadius: 10, padding: 12 }}>
          <div style={{ fontSize: 12, color: "#9a3412" }}>BUSY AMBULANCES</div>
          <div style={{ fontSize: 28, fontWeight: 700 }}>{busyAmbulances}</div>
        </div>
        <div style={{ background: "#f5f3ff", border: "1px solid #c4b5fd", borderRadius: 10, padding: 12 }}>
          <div style={{ fontSize: 12, color: "#5b21b6" }}>AVG ETA (MIN)</div>
          <div style={{ fontSize: 28, fontWeight: 700 }}>{avgEtaMinutes.toFixed(1)}</div>
        </div>
        <div style={{ background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: 10, padding: 12 }}>
          <div style={{ fontSize: 12, color: "#991b1b" }}>COMPLETED (SESSION)</div>
          <div style={{ fontSize: 28, fontWeight: 700 }}>{completedToday}</div>
        </div>
        <div style={{ background: "#eff6ff", border: "1px solid #93c5fd", borderRadius: 10, padding: 12 }}>
          <div style={{ fontSize: 12, color: "#1e3a8a" }}>LIVE SIGNALS ONLINE</div>
          <div style={{ fontSize: 28, fontWeight: 700 }}>{onlineSignals}/{signalRows.length}</div>
        </div>
        <div style={{ background: "#f8fafc", border: "1px solid #cbd5e1", borderRadius: 10, padding: 12 }}>
          <div style={{ fontSize: 12, color: "#334155" }}>AUTOMATION WRITER</div>
          <div style={{ fontSize: 20, fontWeight: 700, color: isAutomationLeader ? "#166534" : "#b45309" }}>
            {isAutomationLeader ? "THIS TAB" : "STANDBY"}
          </div>
        </div>
      </div>

      <div style={{ marginBottom: 20 }}>
        <h3>Alert Center</h3>
        {alerts.length === 0 && <div>No active alerts.</div>}
        {alerts.slice(0, 4).map((alert) => {
          const style = getAlertStyle(alert.type);
          return (
            <div
              key={alert.id}
              style={{
                border: `1px solid ${style.border}`,
                background: style.bg,
                color: style.text,
                borderRadius: 10,
                padding: 10,
                marginBottom: 8
              }}
            >
              <div style={{ fontWeight: 700, fontSize: 12 }}>{alert.type.toUpperCase()}</div>
              <div>{alert.message}</div>
            </div>
          );
        })}
      </div>

      <div style={{ marginBottom: 20 }}>
        <h3>Ambulance Status</h3>
        {ambulances.map((a) => {
          const uiStatus = getAmbulanceUiStatus(a);
          return (
          <div key={a.id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span>{a.id} - {uiStatus}</span>
            <span
              style={{
                width: 10,
                height: 10,
                borderRadius: "50%",
                background: getStatusColor(uiStatus)
              }}
            />
          </div>
        )})}
      </div>

      <div style={{ marginBottom: 20 }}>
        <h3>Incident Queue</h3>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <button
            onClick={() => setIsIncidentQueueExpanded(true)}
            style={{
              border: "1px solid #cbd5e1",
              borderRadius: 8,
              padding: "8px 12px",
              fontSize: 13,
              fontWeight: 600,
              background: "#ffffff",
              cursor: "pointer"
            }}
          >
            Open Incident Queue Screen
          </button>
          <div style={{ fontSize: 12, color: "#475569" }}>
            Showing {filteredIncidentQueue.length} of {incidentQueue.length} incidents
          </div>
        </div>
      </div>

      <div style={{ marginBottom: 20 }}>
        <h3>Traffic Signals (Hardware Queue)</h3>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <button
            onClick={() => setIsTrafficQueueExpanded(true)}
            style={{
              border: "1px solid #cbd5e1",
              borderRadius: 8,
              padding: "8px 12px",
              fontSize: 13,
              fontWeight: 600,
              background: "#ffffff",
              cursor: "pointer"
            }}
          >
            Open Traffic Hardware Queue
          </button>
          <div style={{ fontSize: 12, color: "#475569" }}>
            Total signals: {signalRows.length}
          </div>
        </div>
      </div>

      <div style={{ marginBottom: 20 }}>
        <h3>Victim Blood Group</h3>
        {bloodGroupSource.length === 0 && <div>Blood group will appear when a new accident is reported.</div>}
        {bloodGroupSource.map((a) => (
          <div
            key={`blood-${a.id}`}
            style={{
              display: "grid",
              gridTemplateColumns: "1fr auto",
              gap: 10,
              alignItems: "center",
              border: "1px solid #e5e7eb",
              borderRadius: 10,
              padding: 10,
              marginBottom: 8,
              background: "#ffffff"
            }}
          >
            <div>
              <div style={{ fontSize: 12, color: "#6b7280" }}>VICTIM NAME</div>
              <div style={{ fontWeight: 600 }}>{getVictimName(a)}</div>
              <div style={{ fontSize: 12, color: "#6b7280", marginTop: 4 }}>
                STATUS: {getAccidentStatus(a) || "UNKNOWN"}
              </div>
            </div>
            <div
              style={{
                minWidth: 72,
                textAlign: "center",
                padding: "8px 10px",
                borderRadius: 999,
                border: "1px solid #fecaca",
                background: "#fef2f2",
                color: "#991b1b",
                fontWeight: 700
              }}
            >
              {getBloodGroup(a)}
            </div>
          </div>
        ))}
      </div>

      <div style={{ marginBottom: 20 }}>
        <h3>Hospital Interface</h3>
        {!hospitalDecisionData && (
          <div>No active assigned ambulance case is available for hospital selection right now.</div>
        )}
        {hospitalDecisionData && (
          <div>
            <div
              style={{
                border: "1px solid #dbeafe",
                background: "#f8fbff",
                borderRadius: 10,
                padding: 12,
                marginBottom: 10
              }}
            >
              <div style={{ fontSize: 12, color: "#1d4ed8" }}>CURRENT CASE</div>
              <div style={{ fontWeight: 700, marginTop: 4 }}>
                {getVictimName(hospitalDecisionData.incident)} | {getAccidentStatus(hospitalDecisionData.incident)}
              </div>
              <div style={{ fontSize: 13, color: "#334155", marginTop: 4 }}>
                Ambulance: {hospitalDecisionData.assignedAmbulance?.id ?? "Not Assigned"}
                {" | "}
                Victim Blood Group: {hospitalDecisionData.victimBloodGroup || "UNKNOWN"}
              </div>
            </div>

            {!hospitalDecisionData.ambulancePoint && (
              <div>Ambulance location is not available yet for ranking nearby hospitals.</div>
            )}

            {hospitalDecisionData.ambulancePoint && hospitalDecisionData.rankedHospitals.length === 0 && (
              <div>No hospital capability data is available yet from the hospital system.</div>
            )}

            {hospitalDecisionData.rankedHospitals.map((hospital, index) => (
              <div
                key={`ambulance-hospital-${hospital.id}`}
                style={{
                  border: index === 0 ? "1px solid #86efac" : "1px solid #e5e7eb",
                  background: index === 0 ? "#f0fdf4" : "#ffffff",
                  borderRadius: 10,
                  padding: 12,
                  marginBottom: 10
                }}
              >
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1fr auto",
                    gap: 10,
                    alignItems: "start"
                  }}
                >
                  <div>
                    <div style={{ fontSize: 12, color: "#64748b" }}>
                      {index === 0 ? "NEAREST HOSPITAL" : `RANK #${index + 1}`}
                    </div>
                    <div style={{ fontWeight: 700, fontSize: 18 }}>{hospital.name ?? hospital.id}</div>
                    <div style={{ fontSize: 12, color: "#475569", marginTop: 2 }}>
                      {hospital.lat.toFixed(4)}, {hospital.lng.toFixed(4)}
                    </div>
                  </div>
                  <div
                    style={{
                      minWidth: 96,
                      textAlign: "center",
                      padding: "8px 10px",
                      borderRadius: 999,
                      border: "1px solid #bfdbfe",
                      background: "#eff6ff",
                      color: "#1d4ed8",
                      fontWeight: 700
                    }}
                  >
                    {formatDistanceKm(hospital.distanceMeters)}
                  </div>
                </div>

                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10, marginBottom: 10 }}>
                  <div
                    style={{
                      padding: "6px 10px",
                      borderRadius: 999,
                      border: hospital.matchesBloodGroup ? "1px solid #86efac" : "1px solid #fcd34d",
                      background: hospital.matchesBloodGroup ? "#ecfdf5" : "#fffbeb",
                      color: hospital.matchesBloodGroup ? "#166534" : "#92400e",
                      fontSize: 12,
                      fontWeight: 700
                    }}
                  >
                    {hospital.matchesBloodGroup
                      ? `Blood Match: ${hospitalDecisionData.victimBloodGroup}`
                      : `Blood Match: Not Confirmed`}
                  </div>
                  <div
                    style={{
                      padding: "6px 10px",
                      borderRadius: 999,
                      border: "1px solid #cbd5e1",
                      background: "#f8fafc",
                      color: "#334155",
                      fontSize: 12,
                      fontWeight: 700
                    }}
                  >
                    Specialists: {hospital.specialists.length}
                  </div>
                  <div
                    style={{
                      padding: "6px 10px",
                      borderRadius: 999,
                      border: "1px solid #cbd5e1",
                      background: "#f8fafc",
                      color: "#334155",
                      fontSize: 12,
                      fontWeight: 700
                    }}
                  >
                    Doctors: {hospital.doctors.length}
                  </div>
                </div>

                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))",
                    gap: 10
                  }}
                >
                  <div
                    style={{
                      border: "1px solid #e5e7eb",
                      borderRadius: 10,
                      padding: 10,
                      background: "#f8fafc"
                    }}
                  >
                    <div style={{ fontSize: 12, color: "#64748b", marginBottom: 6 }}>Blood Bank Availability</div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {hospital.bloodGroups.length > 0 ? (
                        hospital.bloodGroups.map((group) => (
                          <span
                            key={`${hospital.id}-blood-${group}`}
                            style={{
                              padding: "5px 8px",
                              borderRadius: 999,
                              background: "#fee2e2",
                              border: "1px solid #fecaca",
                              color: "#991b1b",
                              fontSize: 12,
                              fontWeight: 700
                            }}
                          >
                            {group}
                          </span>
                        ))
                      ) : (
                        <span style={{ fontSize: 13, color: "#475569" }}>No blood bank update from hospital side.</span>
                      )}
                    </div>
                  </div>

                  <div
                    style={{
                      border: "1px solid #e5e7eb",
                      borderRadius: 10,
                      padding: 10,
                      background: "#f8fafc"
                    }}
                  >
                    <div style={{ fontSize: 12, color: "#64748b", marginBottom: 6 }}>Specialists Available</div>
                    <div style={{ fontSize: 13, color: "#0f172a" }}>
                      {hospital.specialists.length > 0 ? hospital.specialists.join(", ") : "No specialist update from hospital side."}
                    </div>
                  </div>

                  <div
                    style={{
                      border: "1px solid #e5e7eb",
                      borderRadius: 10,
                      padding: 10,
                      background: "#f8fafc"
                    }}
                  >
                    <div style={{ fontSize: 12, color: "#64748b", marginBottom: 6 }}>Qualified Doctors</div>
                    <div style={{ fontSize: 13, color: "#0f172a" }}>
                      {hospital.doctors.length > 0 ? hospital.doctors.join(", ") : "No doctor availability update from hospital side."}
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div style={{ marginBottom: 20 }}>
        <h3>Audit Log</h3>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <button
            onClick={() => setIsAuditLogExpanded(true)}
            style={{
              border: "1px solid #cbd5e1",
              borderRadius: 8,
              padding: "8px 12px",
              fontSize: 13,
              fontWeight: 600,
              background: "#ffffff",
              cursor: "pointer"
            }}
          >
            Open Audit Log
          </button>
          <div style={{ fontSize: 12, color: "#475569" }}>
            Total entries: {auditLog.length}
          </div>
        </div>
      </div>

      <div style={{ marginBottom: 12 }}>
        <h3>Map Layers</h3>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
          <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <input type="checkbox" checked={showAccidentLayer} onChange={(e) => setShowAccidentLayer(e.target.checked)} />
            Accidents
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <input type="checkbox" checked={showAmbulanceLayer} onChange={(e) => setShowAmbulanceLayer(e.target.checked)} />
            Ambulances
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <input type="checkbox" checked={showRouteLayer} onChange={(e) => setShowRouteLayer(e.target.checked)} />
            Routes
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <input type="checkbox" checked={showSignalLayer} onChange={(e) => setShowSignalLayer(e.target.checked)} />
            Traffic Signals
          </label>
        </div>
      </div>

      <div style={{ marginBottom: 12 }}>
        <h3>Map Legend</h3>
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 13 }}>
          <span style={{ display: "flex", alignItems: "center", gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: "50%", background: "#ef4444" }} /> Accident</span>
          <span style={{ display: "flex", alignItems: "center", gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: "50%", background: "#16a34a" }} /> Ambulance Available</span>
          <span style={{ display: "flex", alignItems: "center", gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: "50%", background: "#2563eb" }} /> Ambulance Arriving</span>
          <span style={{ display: "flex", alignItems: "center", gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: "50%", background: "#dc2626" }} /> Signal Red</span>
          <span style={{ display: "flex", alignItems: "center", gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: "50%", background: "#16a34a" }} /> Signal Green</span>
        </div>
      </div>

      <div
        style={{ position: "relative", borderRadius: 10, overflow: "hidden", border: "1px solid #d1d5db" }}
        onClick={() => !isMapExpanded && setIsMapExpanded(true)}
      >
        {renderMap("38vh", "compact-map")}
        {!isMapExpanded && (
          <div
            style={{
              position: "absolute",
              right: 12,
              bottom: 12,
              background: "rgba(17,24,39,0.82)",
              color: "#fff",
              borderRadius: 8,
              padding: "6px 8px",
              fontSize: 12
            }}
          >
            Click map to expand
          </div>
        )}
      </div>

      {isMapExpanded && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.6)",
            zIndex: 2500,
            padding: 16
          }}
        >
          <div style={{ marginBottom: 8, display: "flex", justifyContent: "flex-end" }}>
            <button
              onClick={() => setIsMapExpanded(false)}
              style={{
                border: "1px solid #d1d5db",
                background: "#ffffff",
                borderRadius: 8,
                padding: "8px 12px",
                fontWeight: 600,
                cursor: "pointer"
              }}
            >
              Close Fullscreen Map
            </button>
          </div>
          <div style={{ borderRadius: 10, overflow: "hidden", border: "1px solid #d1d5db" }}>
            {renderMap("88vh", "expanded-map")}
          </div>
        </div>
      )}

      {isIncidentQueueExpanded && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.6)",
            zIndex: 2600,
            padding: 16,
            overflowY: "auto"
          }}
        >
          <div
            style={{
              maxWidth: 980,
              margin: "0 auto",
              background: "#ffffff",
              borderRadius: 12,
              border: "1px solid #d1d5db",
              padding: 16
            }}
          >
            <div style={{ marginBottom: 12, display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
              <h3 style={{ margin: 0 }}>Incident Queue</h3>
              <button
                onClick={() => setIsIncidentQueueExpanded(false)}
                style={{
                  border: "1px solid #d1d5db",
                  background: "#ffffff",
                  borderRadius: 8,
                  padding: "8px 12px",
                  fontWeight: 600,
                  cursor: "pointer"
                }}
              >
                Close
              </button>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 10, marginBottom: 10 }}>
              <input
                type="text"
                value={incidentSearchTerm}
                onChange={(e) => setIncidentSearchTerm(e.target.value)}
                placeholder="Search victim, incident ID, ambulance ID"
                style={{
                  border: "1px solid #cbd5e1",
                  borderRadius: 8,
                  padding: "8px 10px",
                  fontSize: 13
                }}
              />
              <select
                value={incidentStatusFilter}
                onChange={(e) => setIncidentStatusFilter(e.target.value)}
                style={{
                  border: "1px solid #cbd5e1",
                  borderRadius: 8,
                  padding: "8px 10px",
                  fontSize: 13,
                  background: "#fff"
                }}
              >
                <option value="ALL">All Statuses</option>
                <option value="WAITING">WAITING</option>
                <option value="DISPATCHED">DISPATCHED</option>
                <option value="ARRIVING">ARRIVING</option>
                <option value="PICKED_UP">PICKED_UP</option>
              </select>
              <button
                onClick={() => {
                  setIncidentSearchTerm("");
                  setIncidentStatusFilter("ALL");
                }}
                style={{
                  border: "1px solid #cbd5e1",
                  borderRadius: 8,
                  padding: "8px 10px",
                  fontSize: 13,
                  background: "#f8fafc",
                  cursor: "pointer"
                }}
              >
                Clear Filters
              </button>
            </div>

            <div style={{ fontSize: 12, color: "#475569", marginBottom: 8 }}>
              Showing {filteredIncidentQueue.length} of {incidentQueue.length} incidents
            </div>
            {incidentQueue.length === 0 && <div>No active incidents in queue.</div>}
            {incidentQueue.length > 0 && filteredIncidentQueue.length === 0 && <div>No incidents match current filters.</div>}
            {filteredIncidentQueue.map((inc) => (
              <div
                key={`queue-${inc.id}`}
                style={{
                  border: "1px solid #e5e7eb",
                  borderRadius: 10,
                  padding: 10,
                  marginBottom: 8,
                  background: "#ffffff"
                }}
              >
                <div style={{ fontWeight: 700 }}>{getVictimName(inc)}</div>
                <div style={{ fontSize: 12, color: "#475569" }}>
                  ID: {inc.id} | STATUS: {getAccidentStatus(inc) || "UNKNOWN"} | HOSPITAL: {getHospitalStatus(inc) || "PENDING"}
                </div>
                <div style={{ fontSize: 12, color: "#475569", marginTop: 2 }}>
                  AGE: {inc.ageMin.toFixed(1)} min | ETA: {inc.etaMin == null ? "-" : `${inc.etaMin.toFixed(1)} min`}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {isTrafficQueueExpanded && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.6)",
            zIndex: 2600,
            padding: 16,
            overflowY: "auto"
          }}
        >
          <div
            style={{
              maxWidth: 980,
              margin: "0 auto",
              background: "#ffffff",
              borderRadius: 12,
              border: "1px solid #d1d5db",
              padding: 16
            }}
          >
            <div style={{ marginBottom: 12, display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
              <h3 style={{ margin: 0 }}>Traffic Signals (Hardware Queue)</h3>
              <button
                onClick={() => setIsTrafficQueueExpanded(false)}
                style={{
                  border: "1px solid #d1d5db",
                  background: "#ffffff",
                  borderRadius: 8,
                  padding: "8px 12px",
                  fontWeight: 600,
                  cursor: "pointer"
                }}
              >
                Close
              </button>
            </div>

            {signalRows.length === 0 && <div>No traffic signal records found.</div>}
            {signalRows.map((signal) => (
              <div
                key={signal.id}
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr auto",
                  gap: 12,
                  alignItems: "center",
                  border: "1px solid #dbeafe",
                  borderRadius: 10,
                  padding: 10,
                  marginBottom: 8,
                  background: "#f8fbff"
                }}
              >
                <div>
                  <div style={{ fontWeight: 600 }}>{signal.name ?? signal.id}</div>
                  <div style={{ fontSize: 12, color: "#475569", marginTop: 3 }}>
                    STATE: {normalizeStatus(signal.state || "RED")} | ONLINE: {signal.online === false ? "NO" : "YES"}
                  </div>
                  <div style={{ fontSize: 12, color: "#475569", marginTop: 3 }}>
                    NEAREST AMB: {signal.nearestAmbulanceId ?? "NONE"}
                    {" | "}
                    DIST: {signal.nearestDistanceMeters == null ? "-" : `${Math.round(signal.nearestDistanceMeters)} m`}
                  </div>
                </div>
                <div
                  style={{
                    minWidth: 70,
                    textAlign: "center",
                    padding: "8px 10px",
                    borderRadius: 999,
                    border: "1px solid #cbd5e1",
                    background: "#ffffff",
                    color: getSignalColor(signal.state || "RED"),
                    fontWeight: 700
                  }}
                >
                  {normalizeStatus(signal.state || "RED")}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {isAuditLogExpanded && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.6)",
            zIndex: 2600,
            padding: 16,
            overflowY: "auto"
          }}
        >
          <div
            style={{
              maxWidth: 980,
              margin: "0 auto",
              background: "#ffffff",
              borderRadius: 12,
              border: "1px solid #d1d5db",
              padding: 16
            }}
          >
            <div style={{ marginBottom: 12, display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
              <h3 style={{ margin: 0 }}>Audit Log</h3>
              <button
                onClick={() => setIsAuditLogExpanded(false)}
                style={{
                  border: "1px solid #d1d5db",
                  background: "#ffffff",
                  borderRadius: 8,
                  padding: "8px 12px",
                  fontWeight: 600,
                  cursor: "pointer"
                }}
              >
                Close
              </button>
            </div>

            {auditLog.length === 0 && <div>No audit entries yet.</div>}
            {auditLog.map((entry) => (
              <div
                key={entry.id}
                style={{
                  borderLeft: "3px solid #93c5fd",
                  padding: "6px 10px",
                  marginBottom: 6,
                  background: "#f8fbff"
                }}
              >
                <div style={{ fontSize: 11, color: "#1e3a8a", fontWeight: 700 }}>{entry.kind.toUpperCase()}</div>
                <div style={{ fontSize: 13 }}>{entry.message}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
