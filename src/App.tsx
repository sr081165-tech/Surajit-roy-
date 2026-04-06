import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Play, Square, Activity, Gauge, Route, Clock, Navigation, History, Trash2, MapPin, Map as MapIcon, LocateFixed, Battery, BatteryCharging } from 'lucide-react';
import { MapContainer, TileLayer, Marker, Popup, useMap, Polyline } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

// Fix leaflet marker icon issue
delete (L.Icon.Default.prototype as any)._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
});

const currentLocationIcon = L.divIcon({
  className: 'bg-transparent border-none',
  html: `
    <div class="relative flex items-center justify-center w-6 h-6">
      <div class="absolute w-full h-full bg-[#4FC3F7] rounded-full animate-ping opacity-40"></div>
      <div class="relative w-4 h-4 bg-[#4FC3F7] border-2 border-white rounded-full shadow-md"></div>
    </div>
  `,
  iconSize: [24, 24],
  iconAnchor: [12, 12],
});

interface Trip {
  id: string;
  date: number;
  distance: number;
  maxSpeed: number;
  avgSpeed: number;
  timeElapsed: number;
}

// Haversine formula to calculate distance between two lat/lon points in km
function calculateDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371; // Radius of the earth in km
  const dLat = deg2rad(lat2 - lat1);
  const dLon = deg2rad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(deg2rad(lat1)) * Math.cos(deg2rad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function deg2rad(deg: number): number {
  return deg * (Math.PI / 180);
}

function formatTime(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  }
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<'tracker' | 'history' | 'map'>('tracker');
  const [trips, setTrips] = useState<Trip[]>([]);
  const [isTracking, setIsTracking] = useState(false);
  const [currentSpeed, setCurrentSpeed] = useState(0);
  const [maxSpeed, setMaxSpeed] = useState(0);
  const [distance, setDistance] = useState(0); // in km
  const [timeElapsed, setTimeElapsed] = useState(0); // in seconds
  const [currentPath, setCurrentPath] = useState<[number, number][]>([]);
  const [accuracy, setAccuracy] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [batteryLevel, setBatteryLevel] = useState<number | null>(null);
  const [isCharging, setIsCharging] = useState<boolean>(false);
  const [sensorData, setSensorData] = useState<{x: number, y: number, z: number} | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  const watchIdRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const lastPositionRef = useRef<GeolocationPosition | null>(null);
  const startTimeRef = useRef<number | null>(null);
  const wakeLockRef = useRef<any>(null);
  const stopTrackingRef = useRef<() => void>(() => {});
  const speedHistoryRef = useRef<number[]>([]);

  const stopTracking = useCallback(() => {
    setIsTracking(false);
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    releaseWakeLock();

    const avgSpeed = timeElapsed > 0 ? distance / (timeElapsed / 3600) : 0;
    
    // Save trip if it has meaningful data (e.g. at least 5 seconds or some distance)
    if (timeElapsed > 5 || distance > 0.05) {
      const newTrip: Trip = {
        id: Date.now().toString(),
        date: Date.now(),
        distance,
        maxSpeed,
        avgSpeed,
        timeElapsed
      };
      const updatedTrips = [newTrip, ...trips];
      setTrips(updatedTrips);
      localStorage.setItem('speedTrackerTrips', JSON.stringify(updatedTrips));
    }

    setCurrentSpeed(0);
  }, [distance, maxSpeed, timeElapsed, trips]);

  useEffect(() => {
    stopTrackingRef.current = stopTracking;
  }, [stopTracking]);

  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(console.error);

      const handleMessage = (event: MessageEvent) => {
        if (event.data && event.data.type === 'STOP_TRACKING') {
          stopTrackingRef.current();
        }
      };
      navigator.serviceWorker.addEventListener('message', handleMessage);
      return () => navigator.serviceWorker.removeEventListener('message', handleMessage);
    }
  }, []);

  useEffect(() => {
    if (!isTracking) return;

    const handleMotion = (event: DeviceMotionEvent) => {
      if (event.accelerationIncludingGravity) {
        setSensorData({
          x: event.accelerationIncludingGravity.x || 0,
          y: event.accelerationIncludingGravity.y || 0,
          z: event.accelerationIncludingGravity.z || 0,
        });
      }
    };

    // Request permission for iOS 13+ devices if needed
    if (typeof (DeviceMotionEvent as any).requestPermission === 'function') {
      (DeviceMotionEvent as any).requestPermission()
        .then((permissionState: string) => {
          if (permissionState === 'granted') {
            window.addEventListener('devicemotion', handleMotion);
          }
        })
        .catch(console.error);
    } else {
      window.addEventListener('devicemotion', handleMotion);
    }

    return () => window.removeEventListener('devicemotion', handleMotion);
  }, [isTracking]);

  useEffect(() => {
    if (isTracking && 'serviceWorker' in navigator && Notification.permission === 'granted') {
      navigator.serviceWorker.ready.then(registration => {
        const accuracyText = accuracy ? `Accuracy: ${Math.round(accuracy)}m` : 'Acquiring GPS...';
        const sensorText = sensorData 
          ? `\nSensors: X:${sensorData.x.toFixed(1)} Y:${sensorData.y.toFixed(1)} Z:${sensorData.z.toFixed(1)}` 
          : '';
          
        registration.showNotification('Speed Tracker Running', {
          body: `Speed: ${Math.round(currentSpeed)} km/h\nDistance: ${distance.toFixed(2)} km\nTime: ${formatTime(timeElapsed)}\n${accuracyText}${sensorText}`,
          tag: 'speed-tracker',
          renotify: true,
          silent: true,
          requireInteraction: true, // Makes the notification persistent
          actions: [
            { action: 'stop', title: '🛑 STOP' }
          ]
        } as any);
      });
    } else if (!isTracking && 'serviceWorker' in navigator) {
      navigator.serviceWorker.ready.then(registration => {
        registration.getNotifications({ tag: 'speed-tracker' }).then(notifications => {
          notifications.forEach(n => n.close());
        });
      });
    }
  }, [isTracking, currentSpeed, distance, timeElapsed, accuracy, sensorData]);

  useEffect(() => {
    const savedTrips = localStorage.getItem('speedTrackerTrips');
    if (savedTrips) {
      try {
        setTrips(JSON.parse(savedTrips));
      } catch (e) {
        console.error('Failed to parse trips', e);
      }
    }
  }, []);

  useEffect(() => {
    let battery: any;
    const updateBattery = () => {
      if (battery) {
        setBatteryLevel(Math.round(battery.level * 100));
        setIsCharging(battery.charging);
      }
    };

    if ('getBattery' in navigator) {
      (navigator as any).getBattery().then((b: any) => {
        battery = b;
        updateBattery();
        battery.addEventListener('levelchange', updateBattery);
        battery.addEventListener('chargingchange', updateBattery);
      }).catch(console.error);
    }

    return () => {
      if (battery) {
        battery.removeEventListener('levelchange', updateBattery);
        battery.removeEventListener('chargingchange', updateBattery);
      }
    };
  }, []);

  const requestWakeLock = async () => {
    try {
      if ('wakeLock' in navigator) {
        // @ts-ignore
        wakeLockRef.current = await navigator.wakeLock.request('screen');
      }
    } catch (err: any) {
      // Silently ignore wake lock errors in iframes where permissions policy might block it
      console.warn('Wake Lock not available in this environment:', err.message);
    }
  };

  const releaseWakeLock = () => {
    if (wakeLockRef.current !== null) {
      wakeLockRef.current.release();
      wakeLockRef.current = null;
    }
  };

  const startTracking = async () => {
    if ('Notification' in window && Notification.permission !== 'granted' && Notification.permission !== 'denied') {
      try {
        await Notification.requestPermission();
      } catch (e) {
        console.error(e);
      }
    }

    if (!navigator.geolocation) {
      setErrorMsg('GPS is not supported by your browser');
      return;
    }

    setErrorMsg(null);
    setIsTracking(true);
    setCurrentSpeed(0);
    setMaxSpeed(0);
    setDistance(0);
    setTimeElapsed(0);
    setCurrentPath([]);
    setAccuracy(null);
    lastPositionRef.current = null;
    startTimeRef.current = Date.now();
    speedHistoryRef.current = [];

    requestWakeLock();

    timerRef.current = window.setInterval(() => {
      if (startTimeRef.current) {
        setTimeElapsed(Math.floor((Date.now() - startTimeRef.current) / 1000));
      }
    }, 1000);

    watchIdRef.current = navigator.geolocation.watchPosition(
      (position) => {
        const acc = position.coords.accuracy;
        setAccuracy(acc);

        // Strict accuracy filter for bike tracking (ignore bad GPS jumps > 25m)
        if (acc > 25) {
          return;
        }

        let rawSpeedInKmH = 0;

        // Always prefer the device's native speed calculation if available (hardware filtered)
        if (position.coords.speed !== null && position.coords.speed >= 0) {
          rawSpeedInKmH = position.coords.speed * 3.6;
        } else if (lastPositionRef.current) {
          // Fallback to manual calculation
          const dist = calculateDistance(
            lastPositionRef.current.coords.latitude,
            lastPositionRef.current.coords.longitude,
            position.coords.latitude,
            position.coords.longitude
          );
          const timeDiff = (position.timestamp - lastPositionRef.current.timestamp) / 1000 / 3600; // in hours
          if (timeDiff > 0) {
            rawSpeedInKmH = dist / timeDiff;
          }
        }

        // Apply smoothing (Simple Moving Average filter) to remove jumps
        speedHistoryRef.current.push(rawSpeedInKmH);
        if (speedHistoryRef.current.length > 3) { // Average over last 3 readings
          speedHistoryRef.current.shift();
        }
        
        let smoothedSpeed = speedHistoryRef.current.reduce((a, b) => a + b, 0) / speedHistoryRef.current.length;

        // Filter out micro-movements (bike standing still GPS drift)
        if (smoothedSpeed < 1.5) smoothedSpeed = 0;
        if (smoothedSpeed > 300) smoothedSpeed = 0; // Sanity check for bikes

        setCurrentSpeed(smoothedSpeed);
        setMaxSpeed((prev) => Math.max(prev, smoothedSpeed));

        // Update distance and path
        if (lastPositionRef.current) {
          const dist = calculateDistance(
            lastPositionRef.current.coords.latitude,
            lastPositionRef.current.coords.longitude,
            position.coords.latitude,
            position.coords.longitude
          );
          // Only add to distance if we actually moved a tiny bit to avoid stationary drift accumulation
          if (dist > 0.001) { 
            setDistance((prev) => prev + dist);
          }
        }

        const newPos: [number, number] = [position.coords.latitude, position.coords.longitude];
        setCurrentPath((prev) => [...prev, newPos]);

        lastPositionRef.current = position;
      },
      (error) => {
        console.error('Error watching position:', error);
        if (error.code === error.PERMISSION_DENIED) {
          setErrorMsg('Location permission denied. Please enable GPS.');
          stopTracking();
        } else if (error.code === error.POSITION_UNAVAILABLE) {
          setErrorMsg('Location unavailable. Waiting for GPS signal...');
        }
      },
      {
        enableHighAccuracy: true, // Equivalent to PRIORITY_HIGH_ACCURACY
        maximumAge: 0, 
        timeout: 5000, // Reduced timeout to encourage faster updates
      }
    );
  };

  const clearHistory = () => {
    setShowDeleteConfirm(true);
  };

  const confirmClearHistory = () => {
    setTrips([]);
    localStorage.removeItem('speedTrackerTrips');
    setShowDeleteConfirm(false);
  };

  useEffect(() => {
    return () => {
      if (watchIdRef.current !== null) navigator.geolocation.clearWatch(watchIdRef.current);
      if (timerRef.current !== null) clearInterval(timerRef.current);
      releaseWakeLock();
    };
  }, []);

  const averageSpeed = timeElapsed > 0 ? distance / (timeElapsed / 3600) : 0;

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-50 flex flex-col font-sans selection:bg-[#4FC3F7]/30">
      {/* Header */}
      <header className="w-full flex items-center justify-center pt-6 pb-4">
        <div className="flex items-center gap-2 text-zinc-400">
          <Navigation className="w-5 h-5 text-[#4FC3F7]" />
          <h1 className="text-lg font-medium tracking-wide uppercase">Speed Tracker</h1>
        </div>
      </header>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col items-center w-full px-6 pb-24">
        {activeTab === 'tracker' ? (
          <main className="flex-1 flex flex-col items-center justify-center w-full max-w-md">
            <div className="relative flex flex-col items-center justify-center w-72 h-72 mb-10">
              {/* Analog Speedometer SVG */}
              <svg className="absolute inset-0 w-full h-full drop-shadow-[0_0_15px_rgba(79,195,247,0.2)]" viewBox="0 0 100 100">
                {/* Background Track */}
                <circle
                  cx="50"
                  cy="50"
                  r="45"
                  fill="none"
                  stroke="#27272a"
                  strokeWidth="6"
                  strokeDasharray="212 283"
                  strokeDashoffset="-35"
                  strokeLinecap="round"
                />
                {/* Speed Progress */}
                <circle
                  cx="50"
                  cy="50"
                  r="45"
                  fill="none"
                  stroke="url(#speedGradient)"
                  strokeWidth="6"
                  strokeDasharray="212 283"
                  strokeDashoffset={212 - (Math.min(currentSpeed, 160) / 160) * 212 - 35}
                  strokeLinecap="round"
                  className="transition-all duration-500 ease-out"
                />
                {/* Tick Marks */}
                {[0, 20, 40, 60, 80, 100, 120, 140, 160].map((tick) => {
                  const angle = -225 + (tick / 160) * 270;
                  const rad = (angle * Math.PI) / 180;
                  const x1 = 50 + 38 * Math.cos(rad);
                  const y1 = 50 + 38 * Math.sin(rad);
                  const x2 = 50 + 42 * Math.cos(rad);
                  const y2 = 50 + 42 * Math.sin(rad);
                  return (
                    <line
                      key={tick}
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke={tick <= currentSpeed ? "#4FC3F7" : "#52525b"}
                      strokeWidth="1.5"
                      className="transition-colors duration-500"
                    />
                  );
                })}
                <defs>
                  <linearGradient id="speedGradient" x1="0%" y1="100%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#4FC3F7" />
                    <stop offset="50%" stopColor="#3b82f6" />
                    <stop offset="100%" stopColor="#FF4D4D" />
                  </linearGradient>
                </defs>
              </svg>

              {/* Digital Display */}
              <div className="absolute flex flex-col items-center justify-center mt-4">
                <span className="text-7xl font-bold tracking-tighter text-white tabular-nums drop-shadow-lg">
                  {Math.round(currentSpeed)}
                </span>
                <span className="text-zinc-400 font-medium tracking-widest uppercase mt-1 text-sm">
                  km/h
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2 mb-6 w-full">
              {isTracking && (
                <div className="flex items-center gap-2 px-4 py-2 bg-zinc-900/80 border border-zinc-800/50 rounded-full text-xs font-medium">
                  <div className={`w-2 h-2 rounded-full ${
                    !accuracy ? 'bg-zinc-500 animate-pulse' :
                    accuracy <= 15 ? 'bg-[#4FC3F7]' : 
                    accuracy <= 25 ? 'bg-yellow-500' : 'bg-[#FF4D4D]'
                  }`}></div>
                  <span className="text-zinc-400">
                    {!accuracy ? 'Acquiring GPS...' : `GPS: ±${Math.round(accuracy)}m`}
                  </span>
                </div>
              )}

              {batteryLevel !== null && (
                <div className="flex items-center gap-1.5 px-3 py-2 bg-zinc-900/80 border border-zinc-800/50 rounded-full text-xs font-medium text-zinc-400">
                  {isCharging ? <BatteryCharging className="w-4 h-4 text-[#4FC3F7]" /> : <Battery className={`w-4 h-4 ${batteryLevel <= 20 ? 'text-[#FF4D4D]' : ''}`} />}
                  <span className={batteryLevel <= 20 && !isCharging ? 'text-[#FF4D4D]' : ''}>{batteryLevel}%</span>
                </div>
              )}
            </div>

            {errorMsg && (
              <div className="mb-6 px-4 py-2 bg-[#FF4D4D]/10 border border-[#FF4D4D]/20 rounded-lg text-[#FF4D4D] text-sm text-center">
                {errorMsg}
              </div>
            )}

            {/* Stats Grid */}
            <div className="grid grid-cols-2 gap-4 w-full">
              <StatCard
                icon={<Activity className="w-4 h-4 text-blue-400" />}
                label="Avg Speed"
                value={averageSpeed.toFixed(1)}
                unit="km/h"
              />
              <StatCard
                icon={<Gauge className="w-4 h-4 text-orange-400" />}
                label="Max Speed"
                value={Math.round(maxSpeed).toString()}
                unit="km/h"
              />
              <StatCard
                icon={<Route className="w-4 h-4 text-purple-400" />}
                label="Distance"
                value={distance.toFixed(2)}
                unit="km"
              />
              <StatCard
                icon={<Clock className="w-4 h-4 text-[#4FC3F7]" />}
                label="Time"
                value={formatTime(timeElapsed)}
                unit=""
              />
            </div>

            {/* Sensor Data */}
            {isTracking && sensorData && (
              <div className="w-full mt-4 bg-zinc-900/80 border border-zinc-800/50 rounded-2xl p-4">
                <div className="flex items-center gap-2 mb-3">
                  <Activity className="w-4 h-4 text-indigo-400" />
                  <span className="text-xs font-medium text-zinc-500 uppercase tracking-wider">Live Sensor Data (XYZ)</span>
                </div>
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="bg-zinc-950 rounded-lg py-2">
                    <span className="block text-xs text-zinc-500 mb-1">X</span>
                    <span className="text-sm font-mono text-zinc-300">{sensorData.x.toFixed(2)}</span>
                  </div>
                  <div className="bg-zinc-950 rounded-lg py-2">
                    <span className="block text-xs text-zinc-500 mb-1">Y</span>
                    <span className="text-sm font-mono text-zinc-300">{sensorData.y.toFixed(2)}</span>
                  </div>
                  <div className="bg-zinc-950 rounded-lg py-2">
                    <span className="block text-xs text-zinc-500 mb-1">Z</span>
                    <span className="text-sm font-mono text-zinc-300">{sensorData.z.toFixed(2)}</span>
                  </div>
                </div>
              </div>
            )}

            {/* Controls */}
            <div className="w-full pt-8 pb-6">
              <button
                onClick={isTracking ? stopTracking : startTracking}
                className={`w-full flex items-center justify-center gap-3 py-4 rounded-2xl text-lg font-bold uppercase tracking-wider transition-all active:scale-[0.98] ${
                  isTracking
                    ? 'bg-[#FF4D4D]/10 text-[#FF4D4D] border border-[#FF4D4D]/50 hover:bg-[#FF4D4D]/20'
                    : 'bg-[#4FC3F7] text-zinc-950 hover:bg-[#4FC3F7]/90 shadow-[0_0_20px_rgba(79,195,247,0.3)]'
                }`}
              >
                {isTracking ? (
                  <>
                    <Square className="w-6 h-6 fill-current" />
                    Stop Tracking
                  </>
                ) : (
                  <>
                    <Play className="w-6 h-6 fill-current" />
                    Start Tracking
                  </>
                )}
              </button>
            </div>
          </main>
        ) : activeTab === 'history' ? (
          <main className="flex-1 flex flex-col w-full max-w-md">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-xl font-semibold text-zinc-100">Trip History</h2>
              {trips.length > 0 && (
                <button
                  onClick={clearHistory}
                  className="p-2 text-zinc-500 hover:text-[#FF4D4D] hover:bg-[#FF4D4D]/10 rounded-lg transition-colors"
                  title="Clear History"
                >
                  <Trash2 className="w-5 h-5" />
                </button>
              )}
            </div>

            {trips.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-20 text-zinc-500">
                <History className="w-12 h-12 mb-4 opacity-20" />
                <p>No trips recorded yet.</p>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {trips.map((trip) => (
                  <div key={trip.id} className="bg-zinc-900/80 border border-zinc-800/50 rounded-2xl p-4">
                    <div className="flex items-center justify-between mb-4 pb-3 border-b border-zinc-800">
                      <div className="flex items-center gap-2 text-zinc-400 text-sm font-medium">
                        <MapPin className="w-4 h-4 text-[#4FC3F7]" />
                        {new Date(trip.date).toLocaleDateString(undefined, { 
                          weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' 
                        })}
                      </div>
                      <div className="text-zinc-500 text-sm font-mono">
                        {formatTime(trip.timeElapsed)}
                      </div>
                    </div>
                    
                    <div className="grid grid-cols-3 gap-2">
                      <div className="flex flex-col">
                        <span className="text-xs text-zinc-500 uppercase tracking-wider mb-1">Dist</span>
                        <span className="text-lg font-semibold text-zinc-100">{trip.distance.toFixed(2)}<span className="text-xs text-zinc-500 ml-1">km</span></span>
                      </div>
                      <div className="flex flex-col">
                        <span className="text-xs text-zinc-500 uppercase tracking-wider mb-1">Max</span>
                        <span className="text-lg font-semibold text-zinc-100">{Math.round(trip.maxSpeed)}<span className="text-xs text-zinc-500 ml-1">km/h</span></span>
                      </div>
                      <div className="flex flex-col">
                        <span className="text-xs text-zinc-500 uppercase tracking-wider mb-1">Avg</span>
                        <span className="text-lg font-semibold text-zinc-100">{trip.avgSpeed.toFixed(1)}<span className="text-xs text-zinc-500 ml-1">km/h</span></span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </main>
        ) : (
          <main className="flex-1 flex flex-col w-full max-w-md h-full pb-4">
            <MapTab currentPath={currentPath} isTracking={isTracking} />
          </main>
        )}
      </div>

      {/* Bottom Navigation */}
      <nav className="fixed bottom-0 left-0 right-0 bg-zinc-950/90 backdrop-blur-md border-t border-zinc-900 pb-safe">
        <div className="flex justify-center max-w-md mx-auto">
          <button
            onClick={() => setActiveTab('tracker')}
            className={`flex-1 flex flex-col items-center justify-center py-4 gap-1 transition-colors ${
              activeTab === 'tracker' ? 'text-[#4FC3F7]' : 'text-zinc-500 hover:text-zinc-300'
            }`}
          >
            <Gauge className="w-6 h-6" />
            <span className="text-xs font-medium uppercase tracking-wider">Tracker</span>
          </button>
          <button
            onClick={() => setActiveTab('map')}
            className={`flex-1 flex flex-col items-center justify-center py-4 gap-1 transition-colors ${
              activeTab === 'map' ? 'text-[#4FC3F7]' : 'text-zinc-500 hover:text-zinc-300'
            }`}
          >
            <MapIcon className="w-6 h-6" />
            <span className="text-xs font-medium uppercase tracking-wider">Map</span>
          </button>
          <button
            onClick={() => setActiveTab('history')}
            className={`flex-1 flex flex-col items-center justify-center py-4 gap-1 transition-colors ${
              activeTab === 'history' ? 'text-[#4FC3F7]' : 'text-zinc-500 hover:text-zinc-300'
            }`}
          >
            <History className="w-6 h-6" />
            <span className="text-xs font-medium uppercase tracking-wider">History</span>
          </button>
        </div>
      </nav>

      {/* Delete Confirmation Modal */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 z-[500] flex items-center justify-center bg-black/60 backdrop-blur-sm px-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 w-full max-w-sm shadow-2xl">
            <h3 className="text-xl font-semibold text-zinc-100 mb-2">Clear History</h3>
            <p className="text-zinc-400 mb-6">Are you sure you want to delete all trip history? This action cannot be undone.</p>
            <div className="flex gap-3">
              <button
                onClick={() => setShowDeleteConfirm(false)}
                className="flex-1 py-3 rounded-xl font-medium bg-zinc-800 text-zinc-300 hover:bg-zinc-700 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={confirmClearHistory}
                className="flex-1 py-3 rounded-xl font-medium bg-[#FF4D4D] text-white hover:bg-[#FF4D4D]/90 transition-colors shadow-[0_0_15px_rgba(255,77,77,0.3)]"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function MapTab({ currentPath, isTracking }: { currentPath: [number, number][], isTracking: boolean }) {
  const [position, setPosition] = useState<[number, number] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!navigator.geolocation) {
      setError('Geolocation is not supported');
      return;
    }

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        setPosition([pos.coords.latitude, pos.coords.longitude]);
      },
      (err) => {
        setError(err.message);
      },
      { enableHighAccuracy: true }
    );

    return () => navigator.geolocation.clearWatch(watchId);
  }, []);

  if (error) {
    return <div className="flex items-center justify-center h-full text-[#FF4D4D]">{error}</div>;
  }

  if (!position) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-zinc-400 gap-3">
        <div className="w-8 h-8 border-4 border-[#4FC3F7] border-t-transparent rounded-full animate-spin"></div>
        <p>Locating...</p>
      </div>
    );
  }

  return (
    <div className="w-full h-full min-h-[400px] rounded-2xl overflow-hidden border border-zinc-800 relative z-0">
      <MapContainer center={position} zoom={15} style={{ height: '100%', width: '100%' }}>
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <Marker position={position} icon={currentLocationIcon}>
          <Popup>You are here</Popup>
        </Marker>
        {isTracking && currentPath.length > 1 && (
          <Polyline positions={currentPath} pathOptions={{ color: '#4FC3F7', weight: 4 }} />
        )}
        <RecenterControl position={position} />
      </MapContainer>
    </div>
  );
}

function RecenterControl({ position }: { position: [number, number] }) {
  const map = useMap();
  return (
    <button
      onClick={(e) => {
        e.preventDefault();
        map.setView(position, 16);
      }}
      className="absolute bottom-6 right-6 z-[400] bg-zinc-900 border border-zinc-700 p-3 rounded-full shadow-lg text-[#4FC3F7] hover:bg-zinc-800 transition-colors flex items-center justify-center cursor-pointer"
      title="Recenter Map"
    >
      <LocateFixed className="w-6 h-6" />
    </button>
  );
}

function StatCard({ icon, label, value, unit }: { icon: React.ReactNode; label: string; value: string; unit: string }) {
  return (
    <div className="flex flex-col bg-zinc-900/80 border border-zinc-800/50 rounded-2xl p-4">
      <div className="flex items-center gap-2 mb-2">
        {icon}
        <span className="text-xs font-medium text-zinc-500 uppercase tracking-wider">{label}</span>
      </div>
      <div className="flex items-baseline gap-1">
        <span className="text-2xl font-semibold text-zinc-100 tabular-nums">{value}</span>
        {unit && <span className="text-xs font-medium text-zinc-500">{unit}</span>}
      </div>
    </div>
  );
}
