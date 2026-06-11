import { useEffect, useMemo, useRef, useState } from "react";
import { MapContainer, Marker, Polyline, Popup, TileLayer, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import markerIcon from "leaflet/dist/images/marker-icon.png";
import markerShadow from "leaflet/dist/images/marker-shadow.png";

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
  return "#475569";
};

const createCircleIcon = (label, color) =>
  L.divIcon({
    className: "",
    html: `<div style="width:32px;height:32px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:${color};color:#fff;font:700 12px sans-serif;border:2px solid #fff;box-shadow:0 4px 14px rgba(15,23,42,.25);">${label}</div>`,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
    popupAnchor: [0, -16]
  });

const crashMarkerIcon = createCircleIcon("A", "#dc2626");
const hospitalMarkerIcon = createCircleIcon("H", "#0f766e");

const createAmbulanceMarkerIcon = (angle = 0, status = "AVAILABLE") =>
  L.divIcon({
    className: "",
    html: `<div style="width:36px;height:36px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:#fff;border:3px solid ${getStatusColor(status)};transform:rotate(${angle}deg);box-shadow:0 4px 14px rgba(15,23,42,.18);font:700 15px sans-serif;color:${getStatusColor(status)};">+</div>`,
    iconSize: [36, 36],
    iconAnchor: [18, 18],
    popupAnchor: [0, -18]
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

function AutoFitBounds({ points }) {
  const map = useMap();

  useEffect(() => {
    if (!points.length) return;
    const bounds = L.latLngBounds(points.map(([lat, lng]) => L.latLng(lat, lng)));
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [36, 36], maxZoom: 14 });
    }
  }, [map, points]);

  return null;
}

function FocusController({ focusRequest, followAmbulanceRef, trackedAmbulances }) {
  const map = useMap();
  const handledRequestId = useRef("");

  useEffect(() => {
    const requestId = focusRequest?.id || "";
    if (!requestId || handledRequestId.current === requestId) return;
    const points = Array.isArray(focusRequest?.points) ? focusRequest.points : [];
    const validPoints = points.filter(
      (point) => Array.isArray(point) && point.length >= 2 && Number.isFinite(point[0]) && Number.isFinite(point[1])
    );
    if (!validPoints.length) return;

    handledRequestId.current = requestId;
    if (validPoints.length === 1) {
      map.setView(validPoints[0], Math.max(map.getZoom(), 15), { animate: true });
      return;
    }

    const bounds = L.latLngBounds(validPoints.map(([lat, lng]) => L.latLng(lat, lng)));
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15, animate: true });
    }
  }, [focusRequest, map]);

  useEffect(() => {
    if (!followAmbulanceRef) return;
    const match = trackedAmbulances.find((item) => item.lookupKeys.includes(followAmbulanceRef));
    if (!match || match.lat == null || match.lng == null) return;
    map.panTo([match.lat, match.lng], { animate: true, duration: 0.5 });
  }, [followAmbulanceRef, map, trackedAmbulances]);

  return null;
}

export default function TrackingMap({
  accidents,
  ambulances,
  routes,
  hospital,
  followAmbulanceRef,
  focusRequest,
  getAccidentLocation,
  getAccidentStatus,
  getAmbulanceLabel,
  getAmbulanceLocation,
  getAmbulanceLookupKeys,
  readField,
  height = 340
}) {
  const [localAmbulances, setLocalAmbulances] = useState({});
  const animationRefs = useRef({});

  const trackedAmbulances = useMemo(
    () =>
      ambulances.map((ambulance) => {
        const latLng = getAmbulanceLocation(ambulance);
        return {
          ...ambulance,
          lat: latLng ? latLng[0] : null,
          lng: latLng ? latLng[1] : null,
          label: getAmbulanceLabel(ambulance),
          lookupKeys: getAmbulanceLookupKeys(ambulance),
          liveStatus: normalizeStatus(readField(ambulance, ["status"], "UNKNOWN")) || "UNKNOWN"
        };
      }),
    [ambulances, getAmbulanceLabel, getAmbulanceLocation, getAmbulanceLookupKeys, readField]
  );

  useEffect(() => {
    setLocalAmbulances((prev) => {
      const next = {};
      trackedAmbulances.forEach((ambulance) => {
        next[ambulance.id] = {
          lat: ambulance.lat ?? prev[ambulance.id]?.lat ?? null,
          lng: ambulance.lng ?? prev[ambulance.id]?.lng ?? null,
          angle: prev[ambulance.id]?.angle ?? 0
        };
      });
      return next;
    });
  }, [trackedAmbulances]);

  useEffect(() => {
    trackedAmbulances.forEach((ambulance) => {
      const previous = localAmbulances[ambulance.id];
      if (!previous || ambulance.lat == null || ambulance.lng == null || previous.lat == null || previous.lng == null) {
        return;
      }
      if (getDistanceMeters(previous.lat, previous.lng, ambulance.lat, ambulance.lng) < 2) return;
      if (animationRefs.current[ambulance.id]) {
        window.cancelAnimationFrame(animationRefs.current[ambulance.id]);
      }

      const targetAngle = getAngle(previous.lat, previous.lng, ambulance.lat, ambulance.lng);
      const start = performance.now();
      const duration = 700;

      const tick = (now) => {
        const t = Math.min(1, (now - start) / duration);
        setLocalAmbulances((current) => ({
          ...current,
          [ambulance.id]: {
            lat: previous.lat + (ambulance.lat - previous.lat) * t,
            lng: previous.lng + (ambulance.lng - previous.lng) * t,
            angle: targetAngle
          }
        }));
        if (t < 1) {
          animationRefs.current[ambulance.id] = window.requestAnimationFrame(tick);
        }
      };

      animationRefs.current[ambulance.id] = window.requestAnimationFrame(tick);
    });

    return () => {
      Object.values(animationRefs.current).forEach((id) => window.cancelAnimationFrame(id));
    };
  }, [localAmbulances, trackedAmbulances]);

  const fitPoints = useMemo(() => {
    const points = [[hospital.lat, hospital.lng]];

    accidents.forEach((accident) => {
      const loc = getAccidentLocation(accident);
      if (loc) points.push(loc);
    });

    trackedAmbulances.forEach((ambulance) => {
      const local = localAmbulances[ambulance.id];
      const lat = local?.lat ?? ambulance.lat;
      const lng = local?.lng ?? ambulance.lng;
      if (lat != null && lng != null) {
        points.push([lat, lng]);
      }
    });

    return points;
  }, [accidents, getAccidentLocation, hospital.lat, hospital.lng, localAmbulances, trackedAmbulances]);

  return (
    <div style={{ height, borderRadius: 10, overflow: "hidden", border: "1px solid #d1d5db" }}>
      <MapContainer center={[hospital.lat, hospital.lng]} zoom={13} style={{ height: "100%", width: "100%" }}>
        <AutoFitBounds points={fitPoints} />
        <FocusController
          focusRequest={focusRequest}
          followAmbulanceRef={followAmbulanceRef}
          trackedAmbulances={trackedAmbulances}
        />
        <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
        <Marker position={[hospital.lat, hospital.lng]} icon={hospitalMarkerIcon}>
          <Popup>{hospital.name}</Popup>
        </Marker>
        {accidents.map((accident) => {
          const loc = getAccidentLocation(accident);
          if (!loc) return null;
          return (
            <Marker key={accident.id} position={loc} icon={crashMarkerIcon}>
              <Popup>
                {String(readField(accident, ["patientName", "userName", "victimName", "name"], "Unknown"))}
                <br />
                {getAccidentStatus(accident)}
              </Popup>
            </Marker>
          );
        })}
        {trackedAmbulances.map((ambulance) => {
          const local = localAmbulances[ambulance.id];
          const lat = local?.lat ?? ambulance.lat;
          const lng = local?.lng ?? ambulance.lng;
          if (lat == null || lng == null) return null;

          return (
            <Marker
              key={ambulance.id}
              position={[lat, lng]}
              icon={createAmbulanceMarkerIcon(local?.angle ?? 0, ambulance.liveStatus)}
            >
              <Popup>
                {ambulance.label}
                <br />
                {ambulance.liveStatus}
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
