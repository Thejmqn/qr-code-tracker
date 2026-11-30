import { useEffect, useRef, useState } from 'react'
import JSZip from 'jszip'
import * as L from 'leaflet'
import markerIcon from 'leaflet/dist/images/marker-icon.png'
import markerIconRetina from 'leaflet/dist/images/marker-icon-2x.png'
import markerShadow from 'leaflet/dist/images/marker-shadow.png'
import * as QRCode from 'qrcode'
import { validate as isUuid, v4 as uuidv4 } from 'uuid'
import './App.css'
import 'leaflet/dist/leaflet.css'

type Location = {
  id: number
  name: string
  lat: number
  lng: number
}

type LinkIndex = {
  trackers: string[]
  locations: string[]
}

type TrackerVisits = {
  tracker_name: string | null
  locations: Array<{
    id: number
    name: string | null
    latitude: number | null
    longitude: number | null
    visits: Array<{ id: number; fingerprint: string | null; email: string | null; created_at: string }>
  }>
}

type CreatedTracker = {
  tracker: { id: number; name: string | null; link: string; created_at: string }
  locations: Array<{
    id: number
    tracker_id: number
    name: string | null
    latitude: number | null
    longitude: number | null
    link: string | null
    created_at: string
  }>
}

type LocationQRCode = {
  id: number
  name: string
  dataUrl: string
}

const qrAPI: string = (import.meta.env.QR_BACKEND_API ?? '').trim().replace(/\/+$/, '')
type RecordedVisit = { locationName: string; fingerprint: string }
const fingerprintRequests = new Map<string, Promise<RecordedVisit>>()

function recordFingerprint(locationLink: string): Promise<RecordedVisit> {
  const existingRequest = fingerprintRequests.get(locationLink)
  if (existingRequest) return existingRequest

  const request = (async () => {
    const { default: FingerprintJS } = await import('@fingerprintjs/fingerprintjs')
    const agent = await FingerprintJS.load()
    const { visitorId } = await agent.get()
    const response = await fetch(`${qrAPI}/fingerprint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ location: locationLink, fingerprint: visitorId }),
    })
    if (!response.ok) throw new Error(`Could not record fingerprint (${response.status})`)
    const result = await response.json() as { location_name: string }
    return { locationName: result.location_name, fingerprint: visitorId }
  })()

  fingerprintRequests.set(locationLink, request)
  void request.catch(() => {
    if (fingerprintRequests.get(locationLink) === request) {
      fingerprintRequests.delete(locationLink)
    }
  })
  return request
}

function LocationPage({ locationLink }: { locationLink: string }) {
  const [visit, setVisit] = useState<RecordedVisit | null>(null)
  const [error, setError] = useState('')
  const [email, setEmail] = useState('')
  const [problem, setProblem] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitStatus, setSubmitStatus] = useState('')

  useEffect(() => {
    let active = true
    recordFingerprint(locationLink)
      .then((recordedVisit) => {
        if (active) setVisit(recordedVisit)
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : 'Could not record fingerprint.')
      })
    return () => { active = false }
  }, [locationLink])

  const submitContact = async (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!visit || submitting) return
    setSubmitting(true)
    setSubmitStatus('')
    try {
      const response = await fetch(`${qrAPI}/fingerprint/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), fingerprint: visit.fingerprint }),
      })
      if (!response.ok) throw new Error(`Could not save email address (${response.status})`)
      setProblem('')
      window.location.assign('/submit')
    } catch (reason) {
      setSubmitStatus(reason instanceof Error ? reason.message : 'Could not save email address.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <main className="app">
      <h1>Service Request Form</h1>
      {error && <p role="alert">{error}</p>}
      {!error && !visit && <p>Creating form. Please stay on the page.</p>}
      {visit && (
        <form className="location-contact" onSubmit={submitContact}>
          <label htmlFor="contact-email">Email address contact</label>
          <input
            id="contact-email"
            type="email"
            autoComplete="email"
            placeholder="Email address contact"
            required
            maxLength={254}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <label htmlFor="maintenance-problem">
            Enter the maintenance problem you are facing at {visit.locationName}
          </label>
          <textarea
            id="maintenance-problem"
            placeholder={`Enter the maintenance problem you are facing at ${visit.locationName}`}
            rows={4}
            value={problem}
            onChange={(event) => setProblem(event.target.value)}
          />
          <button type="submit" disabled={submitting}>
            {submitting ? 'Submitting…' : 'Submit'}
          </button>
          {submitStatus && <p role="status">{submitStatus}</p>}
        </form>
      )}
    </main>
  )
}

function VisitsMap({ locations }: { locations: TrackerVisits['locations'] }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const markersRef = useRef<L.FeatureGroup | null>(null)

  useEffect(() => {
    if (!containerRef.current) return
    const map = L.map(containerRef.current).setView([0, 0], 2)
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map)
    mapRef.current = map
    markersRef.current = L.featureGroup().addTo(map)

    return () => {
      map.remove()
      mapRef.current = null
      markersRef.current = null
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    const markers = markersRef.current
    if (!map || !markers) return
    markers.clearLayers()

    const icon = L.icon({
      iconUrl: markerIcon,
      iconRetinaUrl: markerIconRetina,
      shadowUrl: markerShadow,
      iconSize: [25, 41],
      iconAnchor: [12, 41],
      popupAnchor: [1, -34],
      shadowSize: [41, 41],
    })

    for (const location of locations) {
      const visits = location.visits.filter((visit) => visit.fingerprint?.trim() || visit.email?.trim())
      const { latitude, longitude } = location
      if (!visits.length || latitude === null || longitude === null
        || !Number.isFinite(latitude) || !Number.isFinite(longitude)
        || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) continue

      const popup = document.createElement('div')
      popup.className = 'visits-map-popup'
      const title = document.createElement('strong')
      title.textContent = location.name || 'Unnamed location'
      const list = document.createElement('ul')
      for (const visit of visits) {
        const item = document.createElement('li')
        item.textContent = [visit.fingerprint?.trim(), visit.email?.trim() ? `(${visit.email})` : '']
          .filter(Boolean).join(' ')
        list.append(item)
      }
      popup.append(title, list)
      L.marker([latitude, longitude], { icon }).bindPopup(popup).addTo(markers)
    }

    if (markers.getLayers().length) {
      map.fitBounds(markers.getBounds(), { padding: [30, 30], maxZoom: 16 })
    } else {
      map.setView([0, 0], 2)
    }
  }, [locations])

  return (
    <section className="map-section" aria-labelledby="visits-map-heading">
      <h2 id="visits-map-heading">Location visits map</h2>
      <div ref={containerRef} className="map" aria-label="Map of Locations with matching visits" />
    </section>
  )
}

function TrackerVisitsPage({ trackerUuid }: { trackerUuid: string }) {
  const [report, setReport] = useState<TrackerVisits | null>(null)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [showFingerprints, setShowFingerprints] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    fetch(`${qrAPI}/visits/${trackerUuid}`, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`Could not load visits (${response.status})`)
        return response.json() as Promise<TrackerVisits>
      })
      .then(setReport)
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : 'Could not load visits.')
        }
      })
    return () => controller.abort()
  }, [trackerUuid])

  if (error) return <main className="app"><p role="alert">{error}</p></main>
  if (!report) return <main className="app"><p>Loading visits…</p></main>

  const query = search.trim().toLowerCase()
  const filteredLocations = report.locations.map((location) => ({
    ...location,
    visits: location.visits.filter((visit) =>
      !query || visit.fingerprint?.toLowerCase().includes(query)
        || visit.email?.toLowerCase().includes(query),
    ),
  })).filter((location) => !query || location.visits.length > 0)

  return (
    <main className="app visits-page">
      <h1>Visits for Tracker {report.tracker_name || 'Unnamed tracker'}:</h1>
      <label htmlFor="visits-search">Filter by fingerprint ID or email address</label>
      <input
        id="visits-search"
        type="search"
        placeholder="Fingerprint ID or email address"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      {report.locations.length === 0 && <p>No locations yet.</p>}
      {query && filteredLocations.length === 0 && <p role="status">No matching visits.</p>}
      <VisitsMap locations={filteredLocations} />
      <button
        className="visits-toggle"
        type="button"
        aria-expanded={showFingerprints}
        aria-controls="fingerprint-list"
        onClick={() => setShowFingerprints((visible) => !visible)}
      >
        {showFingerprints ? 'Hide fingerprints' : 'Show fingerprints'}
      </button>
      <div id="fingerprint-list" hidden={!showFingerprints}>
        {filteredLocations.map((location) => (
          <section key={location.id} className="visits-location">
            <h2>{location.name || 'Unnamed location'}</h2>
            {location.visits.length === 0 ? <p>No visits yet.</p> : (
              <ul>
                {location.visits.map((visit) => (
                  <li key={visit.id}>
                    <span>{visit.fingerprint || 'Unknown fingerprint'}</span>
                    {visit.email?.trim() && <span> ({visit.email})</span>}
                    {' — '}
                    <time dateTime={visit.created_at}>
                      {new Date(visit.created_at).toLocaleString()}
                    </time>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </main>
  )
}

function HomePage() {
  const [locations, setLocations] = useState<Location[]>([])
  const [apiInput, setApiInput] = useState('')
  const [apiStatus, setApiStatus] = useState('')
  const [apiPending, setApiPending] = useState(false)
  const [createdTracker, setCreatedTracker] = useState<CreatedTracker | null>(null)
  const [qrCodes, setQrCodes] = useState<LocationQRCode[] | null>(null)
  const [zipPending, setZipPending] = useState(false)
  const nextLocationId = useRef(0)

  useEffect(() => {
    const map = L.map('map').setView([38.0337, -78.5091], 15)
    let activePopupActions: {
      save: () => void
      close: () => void
      remove: () => void
    } | null = null

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!activePopupActions) return

      const action = event.key === 'Enter' ? activePopupActions.save
        : event.key === 'Escape' ? activePopupActions.close
          : event.key === 'Delete' ? activePopupActions.remove
            : null

      if (action) {
        event.preventDefault()
        event.stopPropagation()
        action()
      }
    }

    document.addEventListener('keydown', handleKeyDown, true)

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map)

    map.on('click', (event) => {
      const locationId = nextLocationId.current++
      const location: Location = {
        id: locationId,
        name: '',
        lat: Number(event.latlng.lat.toFixed(6)),
        lng: Number(event.latlng.lng.toFixed(6)),
      }

      const popup = document.createElement('div')
      popup.className = 'location-popup'

      const label = document.createElement('label')
      const input = document.createElement('input')
      input.id = `location-name-${locationId}`
      input.type = 'text'
      label.htmlFor = input.id
      label.textContent = 'Enter name for this location: '
      const buttons = document.createElement('div')
      buttons.className = 'location-popup-actions'
      const saveButton = document.createElement('button')
      saveButton.type = 'button'
      saveButton.className = 'save-location'
      saveButton.textContent = 'Save'
      const deleteButton = document.createElement('button')
      deleteButton.type = 'button'
      deleteButton.className = 'delete-location'
      deleteButton.textContent = 'Delete'
      buttons.append(saveButton, deleteButton)
      popup.append(label, input, buttons)

      let saved = false
      let savedName = ''
      const marker = L.marker(event.latlng).addTo(map).bindPopup(popup)

      const saveLocation = () => {
        const wasSaved = saved
        const updatedLocation = { ...location, name: input.value }
        setLocations((currentLocations) => wasSaved
          ? currentLocations.map((currentLocation) =>
            currentLocation.id === locationId ? updatedLocation : currentLocation,
          )
          : [...currentLocations, updatedLocation],
        )
        saved = true
        savedName = input.value
        marker.closePopup()
      }

      const deleteLocation = () => {
        marker.closePopup()
        marker.remove()
        setLocations((currentLocations) => currentLocations.filter((currentLocation) =>
          currentLocation.id !== locationId,
        ))
      }

      const actions = {
        save: saveLocation,
        close: () => marker.closePopup(),
        remove: deleteLocation,
      }

      saveButton.addEventListener('click', saveLocation)
      deleteButton.addEventListener('click', deleteLocation)
      marker.on('popupopen', () => {
        input.value = savedName
        activePopupActions = actions
        input.focus()
      })
      marker.on('popupclose', () => {
        if (activePopupActions === actions) activePopupActions = null
        if (!saved) marker.remove()
        else input.value = savedName
      })

      marker.openPopup()
    })

    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
      map.remove()
    }
  }, [])

  const submitTracker = async (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    setCreatedTracker(null)
    setQrCodes(null)
    const name = apiInput.trim()
    if (!name) {
      setApiStatus('Enter a Tracker name.')
      return
    }
    if (!qrAPI) {
      setApiStatus('QR_BACKEND_API is not configured.')
      return
    }

    setApiPending(true)
    setApiStatus('')
    try {
      const trackerUuid = uuidv4()
      const response = await fetch(`${qrAPI}/tracker/${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tracker_uuid: trackerUuid,
          locations: locations.map(({ name, lat, lng }) => ({
            name,
            lat,
            lng,
            uuid: uuidv4(),
          })),
        }),
      })
      if (!response.ok) throw new Error(`Request failed (${response.status})`)
      const result = await response.json() as CreatedTracker
      if (typeof result.tracker?.id !== 'number' || !Array.isArray(result.locations)) {
        throw new Error('The API returned an invalid Tracker response.')
      }
      setCreatedTracker(result)
      try {
        const codes = await Promise.all(result.locations.map(async (location) => {
          if (!location.link?.startsWith('/track/')) {
            throw new Error('A saved Location has an invalid link.')
          }
          const url = new URL(location.link, 'https://qr.servicerequest.org').href
          return {
            id: location.id,
            name: location.name || `Location ${location.id}`,
            dataUrl: await QRCode.toDataURL(url, { width: 256, margin: 2 }),
          }
        }))
        setQrCodes(codes)
        setApiStatus('Tracker and Location QR codes created successfully.')
      } catch (error) {
        setApiStatus(`Tracker created, but QR code generation failed: ${error instanceof Error ? error.message : 'Unknown error'}`)
      }
    } catch (error) {
      setApiStatus(error instanceof Error ? error.message : 'Could not reach the API.')
    } finally {
      setApiPending(false)
    }
  }

  const downloadTracker = async () => {
    if (!createdTracker || !qrCodes) return
    setZipPending(true)
    try {
      const zip = new JSZip()
      zip.file(`tracker-${createdTracker.tracker.id}.json`, JSON.stringify(createdTracker, null, 2))
      const usedNames = new Set<string>()
      for (const code of qrCodes) {
        const safeName = Array.from(
          code.name.trim().replace(/[<>:"/\\|?*]/g, '_'),
          (character) => character.charCodeAt(0) < 32 ? '_' : character,
        ).join('').slice(0, 100).replace(/[. ]+$/g, '')
        const baseName = safeName && !/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(safeName)
          ? safeName : `Location ${code.id}`
        let fileName = `${baseName}.png`
        let suffix = 2
        while (usedNames.has(fileName.toLowerCase())) {
          fileName = `${baseName} (${suffix++}).png`
        }
        usedNames.add(fileName.toLowerCase())
        zip.file(fileName, code.dataUrl.split(',')[1], { base64: true })
      }
      const blob = await zip.generateAsync({ type: 'blob' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `tracker-${createdTracker.tracker.id}.zip`
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 0)
    } catch (error) {
      setApiStatus(error instanceof Error ? error.message : 'Could not create the ZIP file.')
    } finally {
      setZipPending(false)
    }
  }

  return (
    <main className="app">
      <h1>QR Code Fingerprinter</h1>
       <p>Add locations to create a tracker and download its QR codes.</p>

      <section className="map-section" aria-labelledby="map-heading">
        <h2 id="map-heading">Pin locations</h2>
        <p>Click anywhere on the map to add a fingerprinting location</p>
        <div id="map" className="map" aria-label="OpenStreetMap map" />

        <h3>Locations</h3>
        {locations.length === 0 ? <p>No locations added yet.</p> : (
          <ul className="locations" aria-live="polite">
            {locations.map((location) => (
              <li key={location.id}>
                {location.name || 'Unnamed location'} — {location.lat}, {location.lng}
              </li>
            ))}
          </ul>
        )}

        <form className="api-test" onSubmit={submitTracker}>
          <label htmlFor="api-test-input">Tracker name</label>
          <input
            id="api-test-input"
            type="text"
            value={apiInput}
            onChange={(event) => setApiInput(event.target.value)}
          />
          <button type="submit" disabled={apiPending}>
            {apiPending ? 'Submitting…' : 'Submit'}
          </button>
          {apiStatus && <p role="status" aria-live="polite">{apiStatus}</p>}
          {createdTracker && (
            <div className="api-result">
              <p>Tracker Link: {createdTracker.tracker.link}</p>
              {qrCodes && (
                <button type="button" onClick={downloadTracker} disabled={zipPending}>
                  {zipPending ? 'Preparing ZIP…' : 'Download ZIP'}
                </button>
              )}
            </div>
          )}
        </form>
        {qrCodes && qrCodes.length > 0 && (
          <section className="location-qr-codes" aria-label="Location QR codes">
            <h3>Location QR codes</h3>
            {qrCodes.map((code) => (
              <figure key={code.id}>
                <img src={code.dataUrl} alt={`QR code for ${code.name}`} width="256" height="256" />
                <figcaption>{code.name}</figcaption>
              </figure>
            ))}
          </section>
        )}
      </section>
    </main>
  )
}

function App() {
  const [links, setLinks] = useState<LinkIndex | null>(null)
  const [linksError, setLinksError] = useState(qrAPI ? '' : 'QR_BACKEND_API is not configured.')

  useEffect(() => {
    if (!qrAPI || window.location.pathname.replace(/\/+$/, '') === '/submit') return

    const controller = new AbortController()
    fetch(`${qrAPI}/links`, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`Could not load links (${response.status})`)
        return response.json() as Promise<LinkIndex>
      })
      .then(setLinks)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setLinksError(error instanceof Error ? error.message : 'Could not load links.')
        }
      })

    return () => controller.abort()
  }, [])

  const path = window.location.pathname.replace(/\/+$/, '') || '/'
  if (path === '/') return <HomePage />
  if (path === '/submit') {
    return (
      <main className="app">
        <h1>Thank you for submitting a service request. We will be watching it closely!</h1>
      </main>
    )
  }

  if (linksError) return <main className="app"><p role="alert">{linksError}</p></main>
  if (!links) return <main className="app"><p>Loading page…</p></main>

  const trackerMatch = /^\/view\/([0-9a-f-]{36})$/i.exec(path)
  if (trackerMatch && isUuid(trackerMatch[1]) && links.trackers.includes(path)) {
    return <TrackerVisitsPage trackerUuid={trackerMatch[1]} />
  }

  const locationMatch = /^\/track\/([0-9a-f-]{36})\/([0-9a-f-]{36})$/i.exec(path)
  if (locationMatch && isUuid(locationMatch[1]) && isUuid(locationMatch[2])
    && links.locations.includes(path)) {
    return <LocationPage locationLink={path} />
  }

  return <main className="app"><h1>Page not found</h1></main>
}

export default App
