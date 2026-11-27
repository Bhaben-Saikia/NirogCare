/**
 * NearbyStores - Interactive Pharmacy Map & Medicine-Aware Store Locator
 * Automatically detects user location, plots all nearby pharmacies on an interactive
 * Leaflet map, and supports both store-name filtering and medicine availability lookup.
 */

import { useState, useEffect, useMemo } from 'react';
import { motion } from 'framer-motion';
import {
  ArrowLeft,
  MapPin,
  Phone,
  Navigation,
  RefreshCw,
  Pill,
  Search,
  Sparkles,
  Loader2,
  Clock,
  Star,
  ExternalLink,
  LocateFixed,
  X
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useNavigate, useSearchParams, useLocation } from 'react-router-dom';
import {
  searchNearbyPharmacies,
  openDirections,
  openNearbyOnGoogleMaps,
  callPharmacy,
  getUserLocation,
  requestPreciseLocation,
  type Pharmacy,
  type GeolocationResult
} from '@/lib/placesService';
import Header from '@/components/layout/Header';
import FloatingChatButton from '@/components/layout/FloatingChatButton';
import PharmacyMap from '@/components/pharmacy/PharmacyMap';

export default function NearbyStores() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const routeLocation = useLocation();

  const initialMedicineParam =
    searchParams.get('medicine') ||
    (routeLocation.state as { medicine?: string } | null)?.medicine ||
    '';

  const [pharmacies, setPharmacies] = useState<Pharmacy[]>([]);
  const [userCoords, setUserCoords] = useState<GeolocationResult>({
    lat: 26.1844,
    lng: 91.7458,
    city: 'Guwahati'
  });
  const [selectedPharmacyId, setSelectedPharmacyId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isLocatingGps, setIsLocatingGps] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeMedicine, setActiveMedicine] = useState<string>(initialMedicineParam);
  const [showOpenOnly, setShowOpenOnly] = useState(false);

  useEffect(() => {
    const med = searchParams.get('medicine');
    if (med) {
      setActiveMedicine(med);
    }
  }, [searchParams]);

  const loadPharmacies = async (overrideLoc?: GeolocationResult) => {
    setIsLoading(true);
    try {
      const loc = overrideLoc || (await getUserLocation());
      setUserCoords(loc);
      const results = await searchNearbyPharmacies(loc);
      setPharmacies(results);
    } catch (error) {
      console.error('Error loading pharmacies:', error);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadPharmacies();
  }, []);

  const handlePreciseGps = async () => {
    setIsLocatingGps(true);
    try {
      const freshLoc = await requestPreciseLocation();
      setUserCoords(freshLoc);
      await loadPharmacies(freshLoc);
    } finally {
      setIsLocatingGps(false);
    }
  };

  const clearMedicineContext = () => {
    setActiveMedicine('');
    if (searchParams.has('medicine')) {
      const next = new URLSearchParams(searchParams);
      next.delete('medicine');
      setSearchParams(next, { replace: true });
    }
  };

  // Smart dual search:
  // 1) If query matches pharmacy names or addresses -> filter to matching stores.
  // 2) If query does NOT match any store name/address (e.g. user typed a medicine name like
  //    "Paracetamol", "Dolo 650", "Azithromycin", "ORS") -> keep ALL nearby pharmacies on the map
  //    and prioritize Jan Aushadhi / Generic / 24hr / closest medical stores!
  const { displayedPharmacies, isMedicineQueryMode, effectiveMedicineLabel } = useMemo(() => {
    const baseOpen = showOpenOnly ? pharmacies.filter((p) => p.isOpen) : pharmacies;
    const trimmed = searchQuery.trim();

    if (!trimmed) {
      return {
        displayedPharmacies: baseOpen,
        isMedicineQueryMode: Boolean(activeMedicine.trim()),
        effectiveMedicineLabel: activeMedicine.trim()
      };
    }

    const qLower = trimmed.toLowerCase();
    const directMatches = baseOpen.filter(
      (pharmacy) =>
        pharmacy.name.toLowerCase().includes(qLower) ||
        pharmacy.address.toLowerCase().includes(qLower)
    );

    if (directMatches.length > 0) {
      return {
        displayedPharmacies: directMatches,
        isMedicineQueryMode: Boolean(activeMedicine.trim()),
        effectiveMedicineLabel: activeMedicine.trim()
      };
    }

    // Query didn't match a store name -> treat as Medicine Lookup so nearby pharmacies stay visible!
    const rankedForMedicine = [...baseOpen].sort((a, b) => {
      const aGeneric = /aushadhi|generic|apollo|medplus|wellness/i.test(a.name) ? 1 : 0;
      const bGeneric = /aushadhi|generic|apollo|medplus|wellness/i.test(b.name) ? 1 : 0;
      if (aGeneric !== bGeneric && Math.abs(a.distanceMeters - b.distanceMeters) < 2500) {
        return bGeneric - aGeneric;
      }
      return a.distanceMeters - b.distanceMeters;
    });

    return {
      displayedPharmacies: rankedForMedicine,
      isMedicineQueryMode: true,
      effectiveMedicineLabel: trimmed
    };
  }, [pharmacies, searchQuery, showOpenOnly, activeMedicine]);

  return (
    <div className="min-h-screen bg-background">
      <Header />

      <main className="container mx-auto px-4 py-6 pb-24 max-w-4xl">
        {/* Back button */}
        <motion.button
          initial={{ opacity: 0, x: -20 }}
          animate={{ opacity: 1, x: 0 }}
          onClick={() => navigate(-1)}
          className="flex items-center gap-2 text-primary font-medium mb-6 hover:underline"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </motion.button>

        {/* Hero Header */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="relative overflow-hidden gradient-hero rounded-3xl p-6 md:p-8 text-white mb-6"
        >
          <motion.div
            className="absolute top-0 right-0 w-32 h-32 bg-white/10 rounded-full blur-2xl"
            animate={{ scale: [1, 1.2, 1], opacity: [0.3, 0.5, 0.3] }}
            transition={{ duration: 4, repeat: Infinity }}
          />

          <div className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-4">
              <motion.div
                className="p-3 bg-white/20 rounded-2xl backdrop-blur-sm"
                whileHover={{ scale: 1.05, rotate: 5 }}
              >
                <Pill className="w-8 h-8" />
              </motion.div>
              <div>
                <h1 className="font-display text-2xl md:text-3xl font-bold mb-1.5 flex items-center gap-2">
                  Nearby Pharmacies
                  <Sparkles className="w-6 h-6 text-amber-300" />
                </h1>
                <p className="text-white/85 text-sm md:text-base">
                  {userCoords.city
                    ? `Showing medical stores & chemists near ${userCoords.city}`
                    : 'Find real medical stores & pharmacies around your location'}
                </p>
              </div>
            </div>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={isLocatingGps}
              onClick={handlePreciseGps}
              className="rounded-xl bg-white/20 hover:bg-white/30 text-white border border-white/30 backdrop-blur-sm self-start sm:self-center"
            >
              <LocateFixed className={`w-4 h-4 mr-2 ${isLocatingGps ? 'animate-spin' : ''}`} />
              {isLocatingGps ? 'Updating GPS...' : 'Use Precise GPS'}
            </Button>
          </div>
        </motion.div>

        {/* Active Medicine Context Banner */}
        {isMedicineQueryMode && effectiveMedicineLabel && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            className="mb-5 p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-xl bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 shrink-0">
                <Pill className="w-5 h-5" />
              </div>
              <div>
                <p className="text-sm font-bold text-foreground">
                  Finding pharmacies for: <span className="text-primary">{effectiveMedicineLabel}</span>
                </p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Showing {displayedPharmacies.length} nearby medical stores sorted by proximity. Tap any green pin on the map or call ahead to confirm stock.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="rounded-xl text-xs h-8"
                onClick={() => openNearbyOnGoogleMaps(userCoords, effectiveMedicineLabel)}
              >
                <ExternalLink className="w-3.5 h-3.5 mr-1.5" />
                Search on Google Maps
              </Button>
              {activeMedicine && !searchQuery && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-8 w-8 rounded-lg"
                  onClick={clearMedicineContext}
                  title="Clear medicine filter"
                >
                  <X className="w-4 h-4" />
                </Button>
              )}
            </div>
          </motion.div>
        )}

        {/* Search & Filters */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.05 }}
          className="bg-card rounded-2xl border border-border/50 p-4 mb-5"
        >
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                placeholder="Search pharmacy name, area, or medicine (e.g. Paracetamol)..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-10 pr-8 rounded-xl"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            <div className="flex gap-2">
              <Button
                variant={showOpenOnly ? 'default' : 'outline'}
                onClick={() => setShowOpenOnly(!showOpenOnly)}
                className="rounded-xl"
              >
                <Clock className="w-4 h-4 mr-2" />
                Open Now
              </Button>
              <Button
                variant="outline"
                onClick={() => loadPharmacies()}
                disabled={isLoading}
                className="rounded-xl"
                title="Refresh nearby pharmacies"
              >
                <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
              </Button>
            </div>
          </div>
        </motion.div>

        {/* Interactive Multi-Pin Map */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
          className="mb-6"
        >
          <PharmacyMap
            userLocation={userCoords}
            pharmacies={displayedPharmacies}
            selectedPharmacyId={selectedPharmacyId}
            onSelectPharmacy={(pharmacy) => setSelectedPharmacyId(pharmacy.id)}
            medicineQuery={effectiveMedicineLabel || undefined}
            onLocateMe={handlePreciseGps}
            isLocating={isLocatingGps}
            heightClass="h-[340px] md:h-[420px]"
          />
        </motion.div>

        {/* Results Count */}
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <MapPin className="w-4 h-4 text-primary" />
            <span>
              <span className="font-semibold text-foreground">{displayedPharmacies.length}</span>{' '}
              pharmacies near you
              {userCoords.city && (
                <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-primary/10 text-primary">
                  {userCoords.city}
                </span>
              )}
            </span>
          </div>
          {isLoading && <Loader2 className="w-5 h-5 animate-spin text-primary" />}
        </div>

        {/* Pharmacy List */}
        <div className="bg-card rounded-2xl border border-border/50 p-5">
          <div className="flex items-center justify-between mb-4">
            <h4 className="font-bold text-lg flex items-center gap-2">
              <MapPin className="w-5 h-5 text-emerald-500" />
              Closest Medical Stores
            </h4>
          </div>

          {isLoading ? (
            <div className="flex flex-col items-center justify-center py-12">
              <Loader2 className="w-10 h-10 text-primary animate-spin mb-4" />
              <p className="text-muted-foreground">Finding pharmacies near you...</p>
            </div>
          ) : displayedPharmacies.length > 0 ? (
            <div className="grid gap-3">
              {displayedPharmacies.map((pharmacy, index) => {
                const isSelected = selectedPharmacyId === pharmacy.id;
                return (
                  <motion.div
                    key={pharmacy.id}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: Math.min(index * 0.03, 0.3) }}
                    onClick={() => setSelectedPharmacyId(pharmacy.id)}
                    className={`flex items-center justify-between p-4 rounded-xl border cursor-pointer transition-all ${
                      isSelected
                        ? 'bg-primary/10 border-primary shadow-md'
                        : 'bg-muted/50 border-border/50 hover:shadow-md hover:border-primary/30'
                    }`}
                  >
                    <div className="flex items-start gap-3 min-w-0 pr-2">
                      <div
                        className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                          pharmacy.isOpen
                            ? 'bg-emerald-100 dark:bg-emerald-900/30'
                            : 'bg-red-100 dark:bg-red-900/30'
                        }`}
                      >
                        <MapPin
                          className={`w-5 h-5 ${
                            pharmacy.isOpen ? 'text-emerald-600' : 'text-red-600'
                          }`}
                        />
                      </div>
                      <div className="min-w-0">
                        <h5 className="font-semibold truncate">{pharmacy.name}</h5>
                        <p className="text-xs text-muted-foreground line-clamp-1">{pharmacy.address}</p>
                        <div className="flex flex-wrap items-center gap-2 mt-1">
                          <span className="text-xs font-semibold text-primary">
                            {pharmacy.distance}
                          </span>
                          {pharmacy.rating && (
                            <span className="text-xs flex items-center gap-0.5">
                              <Star className="w-3 h-3 fill-yellow-400 text-yellow-400" />
                              {pharmacy.rating.toFixed(1)}
                            </span>
                          )}
                          <span
                            className={`text-xs font-medium px-2 py-0.5 rounded-full ${
                              pharmacy.isOpen
                                ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300'
                                : 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300'
                            }`}
                          >
                            {pharmacy.openingHours || (pharmacy.isOpen ? 'Open' : 'Closed')}
                          </span>
                        </div>
                      </div>
                    </div>
                    <div className="flex gap-2 shrink-0">
                      {pharmacy.phone && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="rounded-lg h-9 px-3"
                          onClick={(e) => {
                            e.stopPropagation();
                            callPharmacy(pharmacy.phone!);
                          }}
                          title="Call pharmacy"
                        >
                          <Phone className="w-4 h-4" />
                        </Button>
                      )}
                      <Button
                        size="sm"
                        className="rounded-lg h-9 px-3 bg-primary"
                        onClick={(e) => {
                          e.stopPropagation();
                          openDirections(pharmacy, userCoords);
                        }}
                        title="Get directions in Google Maps"
                      >
                        <Navigation className="w-4 h-4 mr-1" />
                        Go
                      </Button>
                    </div>
                  </motion.div>
                );
              })}
            </div>
          ) : (
            <div className="text-center py-12">
              <MapPin className="w-12 h-12 text-muted-foreground mx-auto mb-4 opacity-50" />
              <p className="text-lg font-medium text-muted-foreground">No pharmacies found</p>
              <p className="text-sm text-muted-foreground mt-1">
                Try clearing filters or refreshing your location
              </p>
              <Button variant="outline" className="mt-4" onClick={() => loadPharmacies()}>
                <RefreshCw className="w-4 h-4 mr-2" />
                Refresh
              </Button>
            </div>
          )}

          {/* View on Google Maps Link */}
          <div className="mt-4 pt-4 border-t border-border/50">
            <Button
              variant="outline"
              className="w-full rounded-xl"
              onClick={() =>
                openNearbyOnGoogleMaps(userCoords, effectiveMedicineLabel || undefined)
              }
            >
              <ExternalLink className="w-4 h-4 mr-2" />
              {effectiveMedicineLabel
                ? `Open "${effectiveMedicineLabel}" Pharmacies in Google Maps`
                : 'View All Nearby Pharmacies on Google Maps'}
            </Button>
          </div>
        </div>
      </main>

      <FloatingChatButton />
    </div>
  );
}
