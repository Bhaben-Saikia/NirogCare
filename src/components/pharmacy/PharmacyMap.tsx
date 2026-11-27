/**
 * PharmacyMap - Interactive Multi-Pin Leaflet OpenStreetMap Component
 * Renders user location + all nearby pharmacy pins simultaneously with popups,
 * smooth flyTo selection, ResizeObserver tile validation, and zero API keys required.
 */

import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { LocateFixed, Maximize2, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  openDirections,
  openNearbyOnGoogleMaps,
  callPharmacy,
  type Pharmacy,
  type GeolocationResult
} from '@/lib/placesService';

export interface PharmacyMapProps {
  userLocation: GeolocationResult;
  pharmacies: Pharmacy[];
  selectedPharmacyId?: string | null;
  onSelectPharmacy?: (pharmacy: Pharmacy) => void;
  medicineQuery?: string;
  heightClass?: string;
  onLocateMe?: () => void;
  isLocating?: boolean;
}

function makeSvgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

const USER_PIN_ICON = L.icon({
  iconUrl: makeSvgDataUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36">
      <circle cx="18" cy="18" r="16" fill="#3b82f6" fill-opacity="0.22"/>
      <circle cx="18" cy="18" r="9" fill="#2563eb" stroke="#ffffff" stroke-width="3"/>
    </svg>`
  ),
  iconSize: [36, 36],
  iconAnchor: [18, 18],
  popupAnchor: [0, -14]
});

const PHARMACY_PIN_ICON = L.icon({
  iconUrl: makeSvgDataUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="34" height="42" viewBox="0 0 34 42">
      <path d="M17 1C8.7 1 2 7.7 2 16c0 10.6 15 24.5 15 24.5S32 26.6 32 16C32 7.7 25.3 1 17 1z" fill="#059669" stroke="#ffffff" stroke-width="2.2"/>
      <circle cx="17" cy="15.5" r="8.5" fill="#ffffff"/>
      <path d="M17 11v9M12.5 15.5h9" stroke="#059669" stroke-width="2.8" stroke-linecap="round"/>
    </svg>`
  ),
  iconSize: [34, 42],
  iconAnchor: [17, 41],
  popupAnchor: [0, -36]
});

const SELECTED_PHARMACY_PIN_ICON = L.icon({
  iconUrl: makeSvgDataUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="48" viewBox="0 0 34 42">
      <path d="M17 1C8.7 1 2 7.7 2 16c0 10.6 15 24.5 15 24.5S32 26.6 32 16C32 7.7 25.3 1 17 1z" fill="#d97706" stroke="#ffffff" stroke-width="2.4"/>
      <circle cx="17" cy="15.5" r="8.5" fill="#ffffff"/>
      <path d="M17 11v9M12.5 15.5h9" stroke="#d97706" stroke-width="2.8" stroke-linecap="round"/>
    </svg>`
  ),
  iconSize: [40, 48],
  iconAnchor: [20, 47],
  popupAnchor: [0, -40]
});

function createUserPopupElement(city?: string): HTMLElement {
  const wrap = document.createElement('div');
  wrap.style.fontFamily = 'system-ui, sans-serif';
  wrap.style.minWidth = '140px';

  const title = document.createElement('div');
  title.style.fontWeight = '700';
  title.style.fontSize = '13px';
  title.style.color = '#1e293b';
  title.textContent = 'You are here';
  wrap.appendChild(title);

  if (city) {
    const sub = document.createElement('div');
    sub.style.fontSize = '11px';
    sub.style.color = '#64748b';
    sub.textContent = `Near ${city}`;
    wrap.appendChild(sub);
  }
  return wrap;
}

function createPharmacyPopupElement(
  pharmacy: Pharmacy,
  userLocation: GeolocationResult,
  medicineQuery?: string
): HTMLElement {
  const wrap = document.createElement('div');
  wrap.style.fontFamily = 'system-ui, sans-serif';
  wrap.style.minWidth = '190px';
  wrap.style.maxWidth = '240px';

  const title = document.createElement('div');
  title.style.fontWeight = '700';
  title.style.fontSize = '13.5px';
  title.style.color = '#0f172a';
  title.style.marginBottom = '2px';
  title.textContent = pharmacy.name;
  wrap.appendChild(title);

  const addr = document.createElement('div');
  addr.style.fontSize = '11.5px';
  addr.style.color = '#475569';
  addr.style.marginBottom = '6px';
  addr.textContent = pharmacy.address;
  wrap.appendChild(addr);

  const meta = document.createElement('div');
  meta.style.display = 'flex';
  meta.style.alignItems = 'center';
  meta.style.gap = '6px';
  meta.style.marginBottom = '8px';

  const dist = document.createElement('span');
  dist.style.fontSize = '11px';
  dist.style.fontWeight = '700';
  dist.style.color = '#059669';
  dist.textContent = pharmacy.distance;
  meta.appendChild(dist);

  const status = document.createElement('span');
  status.style.fontSize = '10.5px';
  status.style.padding = '1px 6px';
  status.style.borderRadius = '999px';
  status.style.background = pharmacy.isOpen ? '#d1fae5' : '#fee2e2';
  status.style.color = pharmacy.isOpen ? '#065f46' : '#991b1b';
  status.textContent = pharmacy.openingHours || (pharmacy.isOpen ? 'Open' : 'Closed');
  meta.appendChild(status);
  wrap.appendChild(meta);

  if (medicineQuery && medicineQuery.trim()) {
    const medNote = document.createElement('div');
    medNote.style.fontSize = '11px';
    medNote.style.color = '#0369a1';
    medNote.style.background = '#e0f2fe';
    medNote.style.padding = '3px 6px';
    medNote.style.borderRadius = '6px';
    medNote.style.marginBottom = '8px';
    medNote.textContent = `Ask store for: ${medicineQuery.trim()}`;
    wrap.appendChild(medNote);
  }

  const actions = document.createElement('div');
  actions.style.display = 'flex';
  actions.style.gap = '6px';

  const dirBtn = document.createElement('button');
  dirBtn.type = 'button';
  dirBtn.style.flex = '1';
  dirBtn.style.padding = '5px 8px';
  dirBtn.style.borderRadius = '8px';
  dirBtn.style.border = 'none';
  dirBtn.style.background = '#059669';
  dirBtn.style.color = '#ffffff';
  dirBtn.style.fontSize = '11.5px';
  dirBtn.style.fontWeight = '600';
  dirBtn.style.cursor = 'pointer';
  dirBtn.textContent = 'Get Directions';
  dirBtn.addEventListener('click', () => {
    openDirections(pharmacy, userLocation);
  });
  actions.appendChild(dirBtn);

  if (pharmacy.phone) {
    const callBtn = document.createElement('button');
    callBtn.type = 'button';
    callBtn.style.padding = '5px 8px';
    callBtn.style.borderRadius = '8px';
    callBtn.style.border = '1px solid #cbd5e1';
    callBtn.style.background = '#ffffff';
    callBtn.style.color = '#0f172a';
    callBtn.style.fontSize = '11.5px';
    callBtn.style.fontWeight = '600';
    callBtn.style.cursor = 'pointer';
    callBtn.textContent = 'Call';
    callBtn.addEventListener('click', () => {
      callPharmacy(pharmacy.phone!);
    });
    actions.appendChild(callBtn);
  }

  wrap.appendChild(actions);
  return wrap;
}

export default function PharmacyMap({
  userLocation,
  pharmacies,
  selectedPharmacyId,
  onSelectPharmacy,
  medicineQuery,
  heightClass = 'h-[340px] md:h-[420px]',
  onLocateMe,
  isLocating = false
}: PharmacyMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const markersByIdRef = useRef<Map<string, L.Marker>>(new Map());
  const lastBoundsKeyRef = useRef<string>('');

  // Initialize Leaflet map once
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [userLocation.lat, userLocation.lng],
      zoom: 14,
      zoomControl: true,
      scrollWheelZoom: true
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19
    }).addTo(map);

    const group = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerGroupRef.current = group;

    const ro = new ResizeObserver(() => {
      map.invalidateSize();
    });
    ro.observe(el);
    const t = setTimeout(() => map.invalidateSize(), 200);

    return () => {
      clearTimeout(t);
      ro.disconnect();
      markersByIdRef.current.clear();
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, []);

  // Render user pin + all pharmacy pins whenever data changes
  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group) return;

    group.clearLayers();
    markersByIdRef.current.clear();

    // Accuracy / proximity circle around user
    L.circle([userLocation.lat, userLocation.lng], {
      radius: 1500,
      color: '#3b82f6',
      weight: 1.5,
      opacity: 0.35,
      fillColor: '#3b82f6',
      fillOpacity: 0.06
    }).addTo(group);

    // User marker
    const userMarker = L.marker([userLocation.lat, userLocation.lng], {
      icon: USER_PIN_ICON,
      zIndexOffset: 900
    }).addTo(group);
    userMarker.bindPopup(createUserPopupElement(userLocation.city));

    // Pharmacy markers
    pharmacies.forEach((pharmacy) => {
      const { lat, lng } = pharmacy.location;
      if (typeof lat !== 'number' || typeof lng !== 'number' || isNaN(lat) || isNaN(lng)) return;

      const isSelected = selectedPharmacyId === pharmacy.id;
      const marker = L.marker([lat, lng], {
        icon: isSelected ? SELECTED_PHARMACY_PIN_ICON : PHARMACY_PIN_ICON,
        zIndexOffset: isSelected ? 1200 : 500
      }).addTo(group);

      marker.bindPopup(createPharmacyPopupElement(pharmacy, userLocation, medicineQuery));
      marker.on('click', () => {
        onSelectPharmacy?.(pharmacy);
      });

      markersByIdRef.current.set(pharmacy.id, marker);
    });

    // Auto-fit bounds when location or pharmacy set changes
    const boundsKey = `${userLocation.lat.toFixed(4)},${userLocation.lng.toFixed(4)}:${pharmacies
      .slice(0, 10)
      .map((p) => p.id)
      .join('|')}`;

    if (boundsKey !== lastBoundsKeyRef.current) {
      lastBoundsKeyRef.current = boundsKey;
      const nearestSlice = pharmacies.slice(0, 12);
      if (nearestSlice.length > 0) {
        const pts: [number, number][] = [
          [userLocation.lat, userLocation.lng],
          ...nearestSlice.map((p) => [p.location.lat, p.location.lng] as [number, number])
        ];
        const bounds = L.latLngBounds(pts);
        if (bounds.isValid()) {
          map.fitBounds(bounds, { padding: [38, 38], maxZoom: 15 });
        }
      } else {
        map.setView([userLocation.lat, userLocation.lng], 14);
      }
    }
  }, [userLocation, pharmacies, selectedPharmacyId, medicineQuery, onSelectPharmacy]);

  // Smoothly fly to selected pharmacy and open its popup
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !selectedPharmacyId) return;
    const marker = markersByIdRef.current.get(selectedPharmacyId);
    if (marker) {
      const pos = marker.getLatLng();
      map.flyTo(pos, Math.max(map.getZoom(), 16), { duration: 0.6 });
      marker.openPopup();
    }
  }, [selectedPharmacyId]);

  const handleFitAll = () => {
    const map = mapRef.current;
    if (!map) return;
    const nearestSlice = pharmacies.slice(0, 15);
    if (nearestSlice.length > 0) {
      const bounds = L.latLngBounds([
        [userLocation.lat, userLocation.lng],
        ...nearestSlice.map((p) => [p.location.lat, p.location.lng] as [number, number])
      ]);
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [38, 38], maxZoom: 15 });
      }
    } else {
      map.flyTo([userLocation.lat, userLocation.lng], 14, { duration: 0.5 });
    }
  };

  return (
    <div className="relative isolate w-full rounded-2xl overflow-hidden border border-border/60 shadow-sm bg-muted/30">
      <div
        ref={containerRef}
        className={`w-full ${heightClass} [&_.leaflet-tile]:!max-w-none [&_.leaflet-marker-icon]:!max-w-none`}
      />

      {/* Floating Map Controls */}
      <div className="absolute top-3 right-3 z-[500] flex flex-wrap gap-2">
        {onLocateMe && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={isLocating}
            onClick={onLocateMe}
            className="h-8 rounded-xl bg-background/95 hover:bg-background shadow-md border border-border/60 text-xs font-semibold"
          >
            <LocateFixed className={`w-3.5 h-3.5 mr-1.5 text-primary ${isLocating ? 'animate-spin' : ''}`} />
            {isLocating ? 'Locating...' : 'Precise GPS'}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={handleFitAll}
          className="h-8 rounded-xl bg-background/95 hover:bg-background shadow-md border border-border/60 text-xs font-semibold"
        >
          <Maximize2 className="w-3.5 h-3.5 mr-1.5 text-emerald-600" />
          Show All ({pharmacies.length})
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => openNearbyOnGoogleMaps(userLocation, medicineQuery)}
          className="h-8 rounded-xl bg-background/95 hover:bg-background shadow-md border border-border/60 text-xs font-semibold"
        >
          <ExternalLink className="w-3.5 h-3.5 mr-1.5 text-blue-600" />
          Google Maps
        </Button>
      </div>

      {/* Bottom Legend Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 bg-card/95 border-t border-border/50 text-xs text-muted-foreground">
        <div className="flex items-center gap-4">
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <span className="w-2.5 h-2.5 rounded-full bg-blue-600 inline-block ring-2 ring-blue-300" />
            You {userLocation.city ? `(${userLocation.city})` : ''}
          </span>
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-600 inline-block" />
            {pharmacies.length} Nearby Pharmacies
          </span>
        </div>
        <span className="text-[11px]">Tap any green pin for directions or phone</span>
      </div>
    </div>
  );
}
