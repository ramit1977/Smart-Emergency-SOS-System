import { useEffect, useMemo, useRef, useState } from "react";
import { MapContainer, Marker, Polyline, Popup, TileLayer, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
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

const normalizeStatus = (value) => (typeof value === "string" ? value.trim().toUpperCase() : "");

const getStatusColor = (status) => {
  const normalized = normalizeStatus(status);
  if (normalized === "AVAILABLE") return "#16a34a";
  if (normalized === "ARRIVING") return "#2563eb";
  if (normalized === "PICKED_UP") return "#d97706";
  return "#6b7280";
};

const crashMarkerIcon = L.divIcon({
  className: "",
  html: `<img src="${crashImg}" style="width:40px;height:40px;" />`,
  iconSize: [40, 40],
  iconAnchor: [20, 20],
  popupAnchor: [0, -20]
});

const hospitalMarkerIcon = L.divIcon({
  className: "",
  html: `<img src="${hospitalImg}" style="width:45px;height:45px;" />`,
  iconSize: [45, 45],
  iconAnchor: [22, 22],
  popupAnchor: [0, -22]
});

const createAmbulanceMarkerIcon = (angle = 0, status = "AVAILABLE") =>
  L.divIcon({
    className: "",
    html: `<div style="
      width:42px;
      height:42px;
      transform:rotate(${angle}deg);
      transform-origin:center;
      transition:transform 0.12s linear;
    ">
      <img src="${ambulanceImg}" style="
        width:42px;
        height:42px;
        border:2px solid ${getStatusColor(status)};
        border-radius:50%;
        box-shadow:0 0 10px ${getStatusColor(status)};
        background:rgba(255,255,255,0.82);
        box-sizing:border-box;
      " />
    </div>`,
    iconSize: [42, 42],
    iconAnchor: [21, 21],
    popupAnchor: [0, -21]
  });

const getDistanceMeters = (lat1, lng1, lat2, lng2) => {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const earthRadiusM = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const q =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * earthRadiusM * Math.atan2(Math.sqrt(q), Math.sqrt(1 - q));
};

const normalizeAngle = (angle) => ((angle % 360) + 360) % 360;

const getAngle = (lat1, lng1, lat2, lng2) => {
  const dy = lat2 - lat1;
  const dx = lng2 - lng1;
  let angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (angle < 0) angle += 360;
  return normalizeAngle(angle + 180);
};

const getStableAngle = (prevAngle = 0, targetAngle = 0) => {
  const prev = normalizeAngle(prevAngle);
  const target = normalizeAngle(targetAngle);
  let delta = target - prev;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  return prev + delta;
};

const stepAngleToward = (prevAngle = 0, targetAngle = 0, maxStep = 6) => {
  const prev = normalizeAngle(prevAngle);
  const target = normalizeAngle(targetAngle);
  let delta = target - prev;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  if (Math.abs(delta) <= maxStep) return prev + delta;
  return prev + Math.sign(delta) * maxStep;
};

function AutoFitBounds({ points }) {
  const map = useMap();

  useEffect(() => {
    if (!points.length) return;
    const bounds = L.latLngBounds(points.map(([lat, lng]) => L.latLng(lat, lng)));
    if (!bounds.isValid()) return;
    map.fitBounds(bounds, { padding: [40, 40], maxZoom: 14 });
  }, [map, points]);

  return null;
}

function FocusController({ focusRequest, followAmbulanceRef, trackingAmbulances, localAmbulances }) {
  const map = useMap();
  const handledFocusId = useRef("");
  const lastFollowPointRef = useRef(null);
  const lastPanAtRef = useRef(0);

  useEffect(() => {
    const requestId = focusRequest?.id || "";
    if (!requestId || handledFocusId.current === requestId) return;

    const points = Array.isArray(focusRequest?.points)
      ? focusRequest.points.filter(
          (point) => Array.isArray(point) && point.length >= 2 && Number.isFinite(point[0]) && Number.isFinite(point[1])
        )
      : [];

    if (!points.length) return;

    handledFocusId.current = requestId;
    if (points.length === 1) {
      map.setView(points[0], Math.max(map.getZoom(), 15), { animate: true });
      return;
    }

    const bounds = L.latLngBounds(points.map(([lat, lng]) => L.latLng(lat, lng)));
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15, animate: true });
    }
  }, [focusRequest, map]);

  useEffect(() => {
    if (!followAmbulanceRef) return;

    const ambulance = trackingAmbulances.find((item) => item.id === followAmbulanceRef || item.label === followAmbulanceRef);
    if (!ambulance) return;

    const local = localAmbulances[ambulance.id];
    const lat = local?.lat ?? ambulance.lat;
    const lng = local?.lng ?? ambulance.lng;
    if (lat == null || lng == null) return;

    const lastPoint = lastFollowPointRef.current;
    const now = Date.now();
    const movedMeters = lastPoint ? getDistanceMeters(lastPoint.lat, lastPoint.lng, lat, lng) : Infinity;
    const shouldPan = movedMeters >= 20 || now - lastPanAtRef.current >= 1200;

    if (!shouldPan) return;

    lastFollowPointRef.current = { lat, lng };
    lastPanAtRef.current = now;
    map.panTo([lat, lng], { animate: true, duration: 0.6 });
  }, [followAmbulanceRef, localAmbulances, map, trackingAmbulances]);

  return null;
}

export default function TrackingMap({
  accidents,
  ambulances,
  routes,
  hospital,
  hospitals = [],
  followAmbulanceRef,
  focusRequest,
  getAccidentLocation,
  getAmbulanceLabel,
  getAmbulanceLocation,
  readField,
  height = 340
}) {
  const [localAmbulances, setLocalAmbulances] = useState({});
  const animationRefs = useRef({});
  const localAmbulancesRef = useRef({});

  useEffect(() => {
    localAmbulancesRef.current = localAmbulances;
  }, [localAmbulances]);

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
    [ambulances, getAmbulanceLabel, getAmbulanceLocation, readField]
  );

  useEffect(() => {
    setLocalAmbulances((prev) => {
      const next = {};

      trackingAmbulances.forEach((amb) => {
        const isAnimating = Boolean(animationRefs.current[amb.id]);
        next[amb.id] = {
          lat: isAnimating ? prev[amb.id]?.lat ?? amb.lat : amb.lat,
          lng: isAnimating ? prev[amb.id]?.lng ?? amb.lng : amb.lng,
          angle: prev[amb.id]?.angle ?? 0
        };
      });

      return next;
    });
  }, [trackingAmbulances]);

  useEffect(() => {
    const activeAnimationRefs = animationRefs.current;

    trackingAmbulances.forEach((amb) => {
      if (amb.lat == null || amb.lng == null) return;

      const previous = localAmbulancesRef.current[amb.id];
      if (!previous) return;

      const moveDistance = getDistanceMeters(previous.lat, previous.lng, amb.lat, amb.lng);
      if (moveDistance < 2) return;

      if (activeAnimationRefs[amb.id]) {
        window.cancelAnimationFrame(activeAnimationRefs[amb.id]);
      }

      const start = performance.now();
      const duration = 800;
      const targetAngle = getAngle(previous.lat, previous.lng, amb.lat, amb.lng);

      const tick = (now) => {
        const t = Math.min(1, (now - start) / duration);
        const lat = previous.lat + (amb.lat - previous.lat) * t;
        const lng = previous.lng + (amb.lng - previous.lng) * t;

        setLocalAmbulances((current) => {
          const prevAngle = current[amb.id]?.angle ?? targetAngle;
          const stableTarget = getStableAngle(prevAngle, targetAngle);
          return {
            ...current,
            [amb.id]: {
              lat,
              lng,
              angle: stepAngleToward(prevAngle, stableTarget, 4)
            }
          };
        });

        if (t < 1) {
          activeAnimationRefs[amb.id] = window.requestAnimationFrame(tick);
        }
      };

      activeAnimationRefs[amb.id] = window.requestAnimationFrame(tick);
    });

    return () => {
      Object.values(activeAnimationRefs).forEach((id) => window.cancelAnimationFrame(id));
    };
  }, [trackingAmbulances]);

  const fitPoints = useMemo(() => {
    const points = hospitals.length
      ? hospitals
          .filter((item) => item?.lat != null && item?.lng != null)
          .map((item) => [item.lat, item.lng])
      : [[hospital.lat, hospital.lng]];

    accidents.forEach((accident) => {
      const loc = getAccidentLocation(accident);
      if (loc) points.push(loc);
    });

    trackingAmbulances.forEach((amb) => {
      const local = localAmbulances[amb.id];
      const lat = local?.lat ?? amb.lat;
      const lng = local?.lng ?? amb.lng;
      if (lat != null && lng != null) points.push([lat, lng]);
    });

    return points;
  }, [accidents, getAccidentLocation, hospital.lat, hospital.lng, hospitals, localAmbulances, trackingAmbulances]);

  return (
    <div style={{ height, borderRadius: 10, overflow: "hidden", border: "1px solid #d1d5db" }}>
      <MapContainer center={[hospital.lat, hospital.lng]} zoom={13} style={{ height: "100%", width: "100%" }}>
        <AutoFitBounds points={fitPoints} />
        <FocusController
          focusRequest={focusRequest}
          followAmbulanceRef={followAmbulanceRef}
          trackingAmbulances={trackingAmbulances}
          localAmbulances={localAmbulances}
        />
        <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
        {(hospitals.length ? hospitals : [hospital]).map((item, index) => {
          if (item?.lat == null || item?.lng == null) return null;
          return (
            <Marker key={item.id || item.name || `hospital-${index}`} position={[item.lat, item.lng]} icon={hospitalMarkerIcon}>
              <Popup>{item.name || "Hospital"}</Popup>
            </Marker>
          );
        })}
        {accidents.map((accident) => {
          const loc = getAccidentLocation(accident);
          if (!loc) return null;
          return (
            <Marker key={accident.id} position={loc} icon={crashMarkerIcon}>
              <Popup>
                {String(readField(accident, ["patientName", "userName", "victimName", "name"], "Unknown"))}
                <br />
                {normalizeStatus(readField(accident, ["status", "accidentStatus"], "PENDING"))}
              </Popup>
            </Marker>
          );
        })}
        {trackingAmbulances.map((amb) => {
          const local = localAmbulances[amb.id];
          const lat = local?.lat ?? amb.lat;
          const lng = local?.lng ?? amb.lng;
          const angle = local?.angle ?? 0;
          if (lat == null || lng == null) return null;

          return (
            <Marker key={amb.id} position={[lat, lng]} icon={createAmbulanceMarkerIcon(angle, amb.liveStatus)}>
              <Popup>
                {amb.label}
                <br />
                {amb.liveStatus}
              </Popup>
            </Marker>
          );
        })}
        {Object.entries(routes).map(([routeId, route]) => (
          <Polyline
            key={routeId}
            positions={route}
            pathOptions={{ color: "#ef4444", weight: 6, opacity: 0.85, lineCap: "round", lineJoin: "round" }}
          />
        ))}
      </MapContainer>
    </div>
  );
}
