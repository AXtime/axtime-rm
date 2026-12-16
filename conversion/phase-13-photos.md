# Phase 13 — Photos: event photos and car photos

**Goal:** photos at an event, without slowing timing or filling a Pi. Two kinds:

1. **Car photos (vehicle photos).** A volunteer at registration, check-in or tech takes one photo of the car, and it becomes part of the driver's entry. Volunteers at the grid see it beside the car number.
2. **Event photos.** Anyone at the event uploads photos from their phone. They show in a gallery on RM once approved (or at once when a Photographer took them), and approved photos reach live.axti.me during the event.

**Decided (Chris, 2026-12-12):** see [Decisions](#decisions-chris-2026-12-12). The full plan across RM, live.axti.me and the iOS app is the Claude Doc "Photos for events, drivers and cars: plan"; this file is RM's part and the contract the other two follow.

**Outcome you can demo:** at the demo event, a registrar taps **Car photo** on an entry and takes a photo on a phone; it shows at once on Tech and the Car Queuer. A spectator scans the Event photos QR code, uploads three photos, and an event admin approves them on the Photos page; they appear in the event's public Photos tab, then on the event's live.axti.me page when results are idle. Pull the network: everything at the event keeps working.

**Depends on:** Phase 3 (entries, role PINs), Phase 8 (backups, data folder), Phase 10 (live sync). P13.6 touches Phase 12 (USB copier). **rm reference:** none; rm had no photos.

**Not in this phase:** face recognition or blurring, video, photo sales or photographer accounts, full-size downloads for drivers on live, photos in push notifications. The tables leave room for them.

---

## Design

### Three copies, made on the phone
The phone (browser or the iOS app) makes every copy; RM's server never decodes pixels, so a Raspberry Pi spends milliseconds per photo and event Wi-Fi carries small files first.

| Copy | Long edge | Format | Typical size | Used for |
|---|---|---|---|---|
| Original | As taken (4000+ px) | JPEG, hidden data removed | 3–6 MB | Kept for the club (downloads, prints); sent to live's encrypted photo backup |
| Display | 2048 px (car photos: 1600 px) | JPEG, quality 0.82 | 400–700 KB | Large view on RM and live |
| Thumbnail | 480 px | JPEG, quality 0.75 | 30–50 KB | Grids and volunteer screens |

- **Browser:** `<input type="file" accept="image/*">` (with `capture="environment"` for car photos), `createImageBitmap` (applies rotation), a canvas, `toBlob('image/jpeg', q)`. Re-encoding the display copy and thumbnail drops all metadata.
- **Original:** an upright JPEG original (Exif orientation 1 or none) keeps every pixel; its metadata blocks (APP1 Exif and XMP, APP13, and any APPn other than APP0 JFIF, APP2 ICC and APP14 Adobe, plus COM) are removed by walking the JPEG's segments, without decoding (the server does this for every copy). A JPEG with any other orientation is redrawn upright, full size, through the canvas, since removing Exif would lose the rotation. A HEIC or PNG original is converted to a full-size JPEG at quality 0.92 through the canvas. The time it was taken (`DateTimeOriginal`, else the file's `lastModified`) is read before stripping and sent as `takenAt`.
- **Why JPEG:** Safari can't encode WebP from a canvas; every browser and Pi tool reads JPEG.
- **iOS app:** ImageIO makes the same three copies with metadata (GPS included) left out; see the app's chunk A6.
- **Upload order:** display and thumbnail first, so the photo shows and can be approved at once; the original follows in the background and may lag on weak Wi-Fi.

### What RM's server checks
A small pure module, `server/src/domain/photos/jpeg.js`, walks a JPEG's segments: checks `FFD8` and a frame header, reads width and height from the SOF marker, and returns the bytes with any metadata segment (the list above) removed. RM runs it on every file even though the phone already stripped it, so an upload from an old or odd browser can't leak a location. Refused with 400: not a JPEG, progressive or arithmetic-coded frames are fine but no frame header is not, dimensions over the copy's limit (thumbnail 480, display 2048, original 12000), files over the size limit (thumbnail 200 KB, display 2 MB, original 30 MB). No image library and no native module.

### Storage on the RM computer
- Files go in a new **`photos/`** folder in the data folder, `photos/<event id>/<random id>-{d,t,o}.jpg`, beside `uploads/`, never inside it. Car photos saved on a member's car (P13.3) go in `photos/members/`.
- **Backups leave photo files out.** Today `services/backup.js` zips everything under `uploads/` in memory. With originals, a busy event is about 2 GB of photos and a club season about 30 GB, which would make nightly backups slow and far over the 200 MB cloud backup limit. `.axtbak` keeps the photo **rows**; the files have their own copies: the USB stick (P13.6), the event zip, and live (P13.7). A restore from `.axtbak` brings the rows back with the files missing; screens show "photo not on this computer" and offer "Fetch photos from live" when the install is linked.
- **Disk guard:** RM refuses new event photos (car photos still work) when the data folder's disk has under 2 GB free (`fs.statfs`), and the Server settings page shows photo disk use and the warning.
- **Originals:** with the default "Keep originals until they are on live", RM deletes a local original once live confirms it holds it. Display copies and thumbnails stay. Without a live link, nothing is deleted, and the disk warning suggests copying originals to the USB stick first.
- Files are named by random id and served with `Cache-Control: public, max-age=31536000, immutable` (or `private` for files that aren't public), so phones load each thumbnail once. The service worker doesn't cache photos.

### Who uploads and who approves
| Photo | Who | Approval |
|---|---|---|
| Car photo | Anyone with `registration.manage`, `checkin.drivers` or `tech.inspect` (staff logins and role PINs) | None |
| Event photo by a **Photographer** | The new Photographer event-day role (its own PIN, like the other roles) | None |
| Event photo by another volunteer | Any signed-in volunteer of the event | Setting, default none |
| Event photo by anyone else | Anyone at the event (default), or only with the event's **Photo PIN** (setting) | Setting, default required |

- **Permissions:** `photos.upload` (every event-day role, the Photographer, the Photo PIN; anyone when uploads are open, checked in the route from the setting), `photos.moderate` (`club_admin`, `event_admin`, `photographer`).
- **Anonymous upload sessions.** The upload page asks for a session (`POST /events/:id/photo-sessions`): an HttpOnly cookie scoped to the event that can only upload photos and list its own uploads. With the PIN setting, the session needs the Photo PIN (the QR code on the sign carries it after `#`, as the role QR codes do). Sessions end with the event day like PIN sign-ins.
- **Limits:** 50 photos per hour per session and per device address; waiting photos capped at 2 GB per event; the disk guard. **Block this uploader** (on a photo, `photos.moderate`) rejects that session's waiting photos and refuses that session and device address for the rest of the event.
- **States:** `uploading` → `waiting` or `approved`; `waiting` → `approved` or `rejected`; `approved` ⇄ `hidden`. Rejected photos' files are deleted after 7 days. Every change is audited.
- **Approval off** (setting) shows a warning on the settings card: anything uploaded goes public at once.

### Privacy
- No hidden data leaves the phone, and RM strips again (above). Car photos and the upload page never ask for location.
- **Car tags, no faces, no names.** An event photo can be tagged with cars (by the uploader or an approver). A tag is an entry (`photo_cars.participant_id`): the picker shows car number and class, since the same number can be in two classes. A driver's name only appears through their car on that event's results.
- **Opt-out per entry:** `participants.photo_opt_out` ("No photo tags"), set at registration or check-in. Tags with that car are hidden in public, and the car photo is never shown in public or sent to live.
- **Takedown:** any approver hides a photo; hiding takes it off live at the next send.
- **Notice:** the upload page shows "Photos you upload may be shown on the club's results pages" and `docs/photos.md` carries a sample notice for a club's waiver (not legal advice).
- **Credit:** the uploader may type a name; it shows under the photo. No email or phone is collected.

### Settings
Club settings, with an override per event on event setup:

| Key | Values | Default |
|---|---|---|
| `photos.enabled` | `true`, `false` (every photo feature hidden) | `false` |
| `photos.uploads` | `anyone`, `pin` | `anyone` |
| `photos.requireApproval` | `true`, `false` | `true` |
| `photos.autoApproveVolunteers` | `true`, `false` | `true` |
| `photos.liveEvent` | `true`, `false` (event photos on live) | `true` |
| `photos.liveVehicle` | `true`, `false` (car photos on live) | `false` |
| `photos.sendToLive` | `idle`, `after-event`, `never` | `idle` |
| `photos.keepOriginals` | `until-live`, `always` | `until-live` |

Approved photos, car photos included, show on RM's own pages at the event (volunteer screens, the public Photos tab, the driver view). The `live*` settings decide what goes to live.

### Data model
Migration `NNN_photos.sql` (next free number):

```sql
CREATE TABLE photos (
  id                  INTEGER PRIMARY KEY,
  club_id             INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  event_id            INTEGER REFERENCES events(id) ON DELETE CASCADE,  -- null: a member's saved car photo
  kind                TEXT NOT NULL CHECK (kind IN ('vehicle','event')),
  status              TEXT NOT NULL CHECK (status IN ('uploading','waiting','approved','hidden','rejected')),
  display_file        TEXT, thumb_file TEXT, original_file TEXT,   -- relative to photos/
  width INTEGER, height INTEGER, bytes INTEGER,
  original_width INTEGER, original_height INTEGER, original_bytes INTEGER,
  sha256              TEXT, thumb_sha256 TEXT, original_sha256 TEXT,
  original_on_live_at TEXT,
  caption             TEXT NOT NULL DEFAULT '',
  credit              TEXT NOT NULL DEFAULT '',
  uploaded_by         INTEGER REFERENCES users(id) ON DELETE SET NULL,  -- null for anonymous uploads
  upload_session      TEXT,                                            -- session id hash
  upload_address      TEXT,                                            -- for limits and blocking; never public
  taken_at            TEXT,
  created_at          TEXT NOT NULL,
  reviewed_by         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at         TEXT
);
CREATE INDEX photos_event_status ON photos(event_id, status);
CREATE TABLE photo_cars (
  photo_id       INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  PRIMARY KEY (photo_id, participant_id)
);
CREATE TABLE photo_blocks (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  upload_session TEXT, upload_address TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
ALTER TABLE participants ADD COLUMN vehicle_photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL;
ALTER TABLE participants ADD COLUMN photo_opt_out INTEGER NOT NULL DEFAULT 0;
ALTER TABLE member_cars ADD COLUMN photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL;
```

Every table has a primary key (Phase 12's change log needs one). Repo: `db/repos/photos.js`.

### API
Uploads follow the course map's pattern: the raw file as the body, `X-AXTime-Upload: 1`, type checked from the bytes, a generated file name, the file written before the transaction and removed if it fails.

| Route | Permission | What |
|---|---|---|
| `GET /events/:id/photo-upload` | public | `{ enabled, needsPin, needsApproval, limits }` for the upload page |
| `POST /events/:id/photo-sessions` | public (`{ pin }` when `photos.uploads` is `pin`) | Starts an anonymous upload session |
| `POST /events/:id/photos` | `photos.upload`; for `kind: 'vehicle'` a car-photo permission | `{ kind, participantId?, participantIds?, caption?, credit?, takenAt? }` → `201 { photo }` (`uploading`) |
| `PUT /photos/:id/display`, `/thumb`, `/original` | the session that created it | Raw JPEG. Display + thumbnail in → `waiting` or `approved`; a car photo becomes the entry's `vehiclePhotoId` (the old one is deleted) |
| `GET /events/:id/photos` | public: approved; `photos.moderate`: all, `?status=`; `?mine=1`: the caller's own upload session, every state | Gallery, approval queue and the upload page's "my uploads"; public answers carry no user ids, sessions or addresses |
| `GET /photos/:id/display.jpg`, `/thumb.jpg` | public when approved (car photo: unless opted out); else volunteers of the event | The file, cached for good: photo ids are never reused (AUTOINCREMENT) and each copy is sent once |
| `GET /photos/:id/original.jpg` | `photos.moderate` | The original, while on this computer |
| `PATCH /photos/:id` | `photos.moderate` | `{ status?, caption?, participantIds? }` |
| `POST /events/:id/photo-blocks` | `photos.moderate` | `{ photoId }` |
| `DELETE /photos/:id` | `photos.moderate`; car photos also a car-photo permission | Row now, files after commit |
| `PATCH /participants/:id` | existing | adds `photoOptOut` |
| `GET /events/:id/photos.zip?copies=display\|original` | `events.manage` | Streamed zip of approved (or all) photos |

Every write route gets a valid request, an invalid body (400) and a no-permission (403) test.

### Realtime
- A car photo is an entry field (`vehiclePhotoId`, `photoOptOut`), so it rides the existing `reg` and `queue` participant messages.
- Event photos get two streams, each with its own `seq` (the hub counts per event and stream, and a client resyncs on a gap): `photos` for everyone, approved photos only (`photos:init`, `photos:upsert`, `photos:remove`, sent also when an approved photo is hidden, rejected or deleted), and `photo-review` for `photos.moderate` (every state). Names in `realtime/events.js`. Separate streams keep photo traffic from causing `seq` gaps on `reg`, and a waiting upload never shows as a gap to public viewers.

### To live.axti.me (P13.7, rm-live L18–L21)
Two channels; the protocol text goes in `sync-protocol.md` here and in AXtime/rm-live together.

1. **Gallery (public):** when a photo is approved (or needs no approval) and the matching `photos.live*` setting is on, RM queues it. Files first, by fingerprint (`POST /api/v1/photos/missing`, then `PUT /api/v1/photos/<sha256>` for display and thumbnail), then a `photo` change in the normal ingest. Hidden, rejected or deleted → `deleted: true`. Car photos only with `photos.liveVehicle` on and no opt-out.
2. **Photo backup (private, encrypted on live, never served):** every original, plus private photos' display copies and thumbnails (RM can't make a thumbnail without decoding, so a restore needs both) (`PUT /api/v1/photo-backups/<sha256>`, up to 30 MB). Only an install holding that one club sends them, as with cloud backups.

**Priority:** results batches always go first. Photo files go one at a time and only while the results outbox is empty (`photos.sendToLive: idle`, the default), so approved photos reach live during the event without slowing results; `after-event` waits for the event's day to end. RM sends photo kinds only when `hello` lists `photos` in `capabilities`.

### Phase 12 (standby and USB)
Photo rows replicate through the change log like everything else. Photo files are not in changesets: the USB copier copies new files under `photos/` (P13.6), and a standby fetches them over the pairing channel after the database catches up. Until a file arrives, screens show "photo not on this computer".

---

## Chunks

### P13.0 — Plan
This file, the photo additions to `sync-protocol.md` (marked planned until P13.7 and L18 land), the master plan and README rows.

### P13.1 — Photo storage
Migration, `db/repos/photos.js`, `domain/photos/jpeg.js` (segment walker: dimensions, metadata strip, refusals), `services/photos.js` (save files, delete after commit, disk guard via `fs.statfs`, delete rejected after 7 days), photo settings with validation and the event override, `photos/` left out of `.axtbak` (and the restore keeps the existing `photos/` folder), photo disk use on Server settings, `axtime doctor` line.
**Tests:** table-driven JPEG cases (baseline, progressive, Exif with GPS stripped byte-exact to the expected output, XMP, ICC kept, truncated, not JPEG, oversized dimensions); a backup made with photos present holds rows but no photo files, and a restore leaves `photos/` alone; disk guard with an injected `statfs`; settings route valid / 400 / 403.

*As built:* migration `018_photos.sql` (as planned, with `display_bytes` and `thumb_bytes`, times as epoch ms, and the user columns named `uploaded_by_user_id` and `reviewed_by_user_id` so a later account feature can credit and block by account); `db/repos/photos.js`; `domain/photos/jpeg.js` (`cleanJpeg(bytes, { maxDimension })`: walks the segments without decoding, keeps APP0, APP2 ICC_PROFILE and APP14 Adobe, drops every other APPn, COM and anything after the end marker; refuses with `not-jpeg`, `truncated`, `corrupt`, `no-frame` or `too-large`) and `domain/photos/settings.js` (defaults, reading stored values, partial changes, size limits); `services/photos.js` (`createPhotoFiles`: generated names `<event>/<uuid>-{d,t,o}.jpg`, write through a temporary file, a name check so a row can never point outside `photos/`, free space by `statfs`; `clearStalePhotos` in the hourly job: rejected after 7 days, unfinished uploads after a day; `photoStorage` for Server settings). Backups needed no change: `.axtbak` only ever read `uploads/`, so a test now proves photos stay out and a restore leaves `photos/` alone. Photo settings are club settings only for now (`PATCH /clubs/:id` with `photos`, `club.manage`); the per-event override comes with P13.4, where the upload settings are first used. The `axtime doctor` line is left for P13.6 with the other photo copies. Web: `PhotoSettingsCard` on Club settings, photo use and the low-space warning on Server settings.

### P13.2 — Car photos
Routes for `kind: 'vehicle'` (create, upload, read, delete), `vehiclePhotoId` on entries and in `reg`/`queue` messages, the shared web pieces (`web/src/photos/`: copy-maker with canvas and the browser-side segment strip, upload with progress and retry, `CarPhotoButton`, `PhotoThumb`, a large-view dialog), thumbnails on Registration, Check-in, Tech, Car Queuer and Time Keeper, UI kit entries.
**Tests:** API valid / 400 / 403 per route, replacing a car photo deletes the old files after commit, an opted-out entry's car photo isn't public; web unit tests for the copy sizes and the strip; Playwright: take a car photo on Registration (a fixture image through the file input), see it on Tech and the Car Queuer.
*As built:* the copy-maker is `web/src/photoCanvas.js` (canvas drawing) with the testable parts in `web/src/photoCopies.js` (sizes, Exif orientation, the send order) and the pieces are `CarPhoto.vue` (thumbnail, large view, take / retake / remove) and `PhotoThumb.vue` (picture only, for rows that are already buttons). The browser doesn't strip metadata itself: an upright JPEG original goes as it is and the server's `cleanJpeg` strips it; a JPEG with an Exif orientation other than 1 (and HEIC or PNG) is redrawn full size, since stripping Exif would lose the rotation. Uploads show a step ("Preparing photo…", "Sending photo…") rather than a byte count, because `fetch` has no upload progress; a failed upload keeps the picture for Try again. A car photo is finished (and approved) once the display copy and thumbnail are in, and the original follows; a failed original only means it isn't kept. The photo record carries `participant_id` (in migration 018), and a car photo whose entry was removed is cleared hourly. Public entry lists carry `vehiclePhotoId` only when photos are on and the driver hasn't opted out; the event's volunteers always see it. `GET /clubs` now says `photosEnabled`, which tells the volunteer screens to offer the camera button. The camera button is on Registration and Check-in (entry dialog, with the opt-out tick) and on each Tech row; thumbnails show on the Check-in list, the Car Queuer (matches and queue) and the Time Keeper queue. Not done here: `reg`/`queue` socket messages already carry the whole entry on registration screens, so no new message field was needed; the Car Queuer refreshes entries only when it loads or sees an unknown car, so a photo taken meanwhile shows there after a reload. UI kit entries wait for P13.4, where the shared upload pieces settle. The Playwright path takes the photo on Tech (its own project, after the single-club specs, since it adds a club with photos on).

### P13.3 — Saved car photos
"Use for this car next time" stores the photo on the member's car (`member_cars.photo_id`, files copied to `photos/members/`); a new entry for that car starts with it; member page shows it.
**Tests:** registration with a saved car gets its photo; deleting the member's car photo leaves past entries' photos alone.
*As built:* `POST /photos/:id/save-for-car` (registration, check-in or tech) copies the entry's current car photo (display and thumbnail; no original, since a saved photo is for recognising the car) into `photos/members/` as a record with no event, and points the member's matching car at it (same year, make, model and color, ignoring case). A car the member doesn't have yet is added to their cars. `member_cars` rows are replaced whenever a member is saved, so `replaceAll` carries each photo over to the car with the same identity; the form never sends photo ids. A new entry, or a check-in edit that changes the car, gets a copy of that car's saved photo when it has none and photos are on. Saved photos are seen and removed by club staff with `members.manage` or a car-photo permission (event PIN sessions can't, as they have no club-wide scope); removing one leaves past entries' copies alone. Saved photos no car points at any more (car or member removed) are cleared hourly. The member page shows the thumbnail beside the car. A car edited in place on the member page (a typo fixed) keeps its photo by its place in the list; merging members moves the duplicates' saved photos to the kept member's same cars. Not done: entries made by the CSV registration import or multi-day carry-over don't pick up saved photos yet.
*Later (Chris, 2026-12-16):* the member page takes a car photo straight onto a member's car: `POST /members/:id/car-photos` (`members.manage`) starts a record with no event, the display copy and thumbnail go through the usual `PUT /photos/:id/{display,thumb}` (no original for a saved photo; the record stays `uploading`, so it's cleared with other unfinished uploads if never used), then `PUT /members/:id/car-photo` `{ photoId, car: { year, make, model, color } }` puts it on the member's car with that identity (409 if the car changed meanwhile), replacing and deleting its old saved photo. Entries made by the CSV registration import, the carry-over button and Add next day with entries now get their member car's saved photo too (`giveSavedCarPhotos`). A new club photo setting, `showOnScreens` (default on), says whether car photos show on the event-day screens (Car Queuer, Time Keeper, Cone Counter, check-in list); `GET /clubs` gives it as `photosOnScreens`. The Cone Counter tiles show the car photo, and cone counters (`cones.enter`) see every car photo of their event like the other volunteers.

### P13.4 — Event photo uploads
Upload page (`/c/:club/events/:id/photos/upload`, public layout): pick or take several, car numbers, caption, credit, consent tick, per-photo progress, "my uploads" with their state. Anonymous sessions, the Photo PIN and the Photographer role (Worker PINs page), limits and the waiting cap, the QR sign on the Worker PINs print page, the `photos` stream.
**Tests:** open uploads work with no sign-in; with `pin` they need the PIN; limits (51st photo in an hour → 429); a Photographer's upload is approved at once and a guest's waits; with approval off a guest's is approved; disk guard refuses; stream messages per role; Playwright upload path.
*As built:* two new roles, `photographer` (a PIN role with `photos.upload` and `photos.moderate`) and `photo_uploader` (session only, never a user account: `SESSION_ONLY_ROLES`), both on the Worker PINs page while photos are on; the `photo_uploader` PIN is the **Photo PIN**, and its card's QR code opens the upload page with the PIN after `#`. `photos.upload` is every event-day role, the admins and both new roles. `POST /events/:id/photo-sessions` (body `{}`; counted by the login rate limit) gives a visitor a `photo_uploader` session ending at the end of the event's day (and at most 12 hours, as every session without a user now is), only on the event's day, only while uploads are open to anyone, and not to a blocked address; someone already signed in with `photos.upload` keeps their sign-in. With the Photo PIN setting the page signs in through `worker-login` with role `photo_uploader` instead of sending a PIN to `photo-sessions`, so PIN tries share the existing throttle, and a session made before the setting changed no longer uploads. `GET /events/:id/photo-upload` tells the page whether photos are on, whether it needs the PIN, whether this visitor can send and would wait for approval, and the event day's window. An event photo is sent only by the session that started it (`upload_session` is the session id, stored for every event photo with the device address); the approval state is decided when its thumbnail arrives (`statusWhenDone` in `domain/photos/uploads.js`). The hourly limit and the waiting cap don't apply to approvers; the disk guard answers 507. Tags (`participantIds`, up to 20) must be entries of the event; public lists drop tags of entries with "No photo tags". `GET /events/:id/photos` gives the gallery (approved), approvers' list (`?status=` narrows it) or the caller's own (`?mine=1`); each item carries `cars` (car number and class). The uploader may withdraw their own photo while it is uploading or waiting. Both streams (`photos` public, `photo-review` for `photos.moderate`) are in this chunk. Not done here: the per-event override of the photo settings (club settings only for now), and the Photographer's home after PIN login is the upload page until P13.5 adds the Photos page.

### P13.5 — Approval and galleries
Photos page (`photos.moderate`): waiting first, approve / hide / reject, bulk approve, edit car numbers and caption, Block this uploader. Public Photos tab on the event (grid, large view with swipe, filter by car number) and photos of a car in the driver view. "No photo tags" on the entry dialog.
**Tests:** state changes and audit entries; public list hides waiting, hidden, rejected and opted-out tags; block rejects waiting photos and refuses the next upload; Playwright approve path.
*As built:* `PATCH /photos/:id` (`photos.moderate`; event photos only) changes `status` (`canReview`: a finished photo may become approved, hidden or rejected; rejected is final), `caption`, `credit` and `participantIds`, audited as `photo.event.update`. `POST /events/:id/photos/approve` approves the listed photos that are still waiting (others are skipped). `POST /events/:id/photo-blocks` `{ photoId }` blocks a visitor's photo's session and address, rejects that visitor's waiting photos (by session, so others on the address keep theirs) and ends their upload session; a photo from the team (a signed-in user or an event role, even one whose PIN sign-in has ended) is refused (409). Migration `019_photo_uploader_role.sql` adds `photos.uploaded_by_role` for that check. An address block only stops visitors; a volunteer on the same address still sends photos. The public list is paged (60 newest; `?before=<id>`, `?car=<entry id>`; `more` says whether older ones follow), and the `photos` stream's snapshot is the first page. Pages: **Check photos** (`/photos/review`, operator layout, the Photographer's home after PIN login) and **Photos** (`/photos`, public). "Photos of a car in the driver view" is a link from the opened driver on Live Results to the Photos page filtered by that entry, rather than thumbnails in the row, so results stay light on weak Wi-Fi. "No photo tags" is the existing entry tick from P13.2 (`photoOptOut`). The large view moves between photos with buttons, arrow keys and swipes.

### P13.6 — Photo copies
USB live backup copies new files under `photos/` (and removes deleted ones) after the database catches up; the stick's restore brings them back. Event zip download. Standby fetches photo files after takeover (if Phase 12's standby is built by then; else noted in that phase).
**Tests:** copier with a temp "stick"; a pulled stick doesn't delay a photo upload; zip contents.

*As built:* the USB writer (`usb/writer.js`, the helper process) gets `photosDir` and mirrors `photos/<event>/` and `photos/members/` onto the drive's `photos/` after the database and the course maps, leaving out `.partial` files. It walks a folder again only when the folder's own time changes (every new photo is a rename into it, and removals change it too), and only trusts a time older than two seconds, so a busy event's thousands of files aren't stat'ed on every pass. Photos are copied for at most 2 s per pass, after the database batch and its status, then the pass returns `more`, so the database copy never waits behind gigabytes of originals; a safe removal doesn't wait for photos. A photo that would leave less than max(256 MB, twice the database copy) free isn't copied, and the drive reports "too full for the photos" (`full`), so the data always has room. A photo removed here while it is being copied is skipped, not an error. A pulled stick can't delay an upload: photos are written to the data folder by the server, and only the helper touches the drive (as for the database since P12.5), so no new test was needed for that. `restoreUsb` copies the drive's photos into `photos/` while preparing, before the swap and before the USB writer resumes (a writer pointed at that drive mirrors `photos/` onto it and would remove photos not copied yet), keeping files already there (names are random and files never change); a failed restore only leaves extra files. `GET /events/:id/photos.zip?copy=original|display` (`events.manage` or `photos.moderate`): approved event photos in `event-photos/photo-<id>[-credit].jpg`, and for `events.manage` each entry's current car photo in `car-photos/<number>-<class>-<id>.jpg`; an original no longer here falls back to the display copy; files missing from this computer are left out; a time a zip can't hold (before 1980, a camera with its clock reset) uses the upload time; a car photo two entries share goes in once. Streamed with fflate's `Zip` and `ZipPassThrough` (no compression, Zip64 past 4 GB, already a dependency), reading the next file only when the response has drained (`services/photoZip.js`; names in `domain/photos/download.js`). **Check photos** has **Download all** and **Download smaller**. The `axtime doctor` **Photos** line (count, size, originals, free space; a warning under 2 GB free) is here too. Not done: a standby fetching photo files, since Phase 12's warm standby isn't built yet (noted there for when it is).

### P13.7 — To live
Trigger-fed `photo` change kind (new migration), `wire.js` photo fields, photo sender in `syncSender.js` (fingerprint check, file upload, low priority, `capabilities` check), photo backup sender, `original_on_live_at` and local original cleanup, "Fetch photos from live" after a restore. Needs rm-live L18 (gallery) and L21 (photo backup).
**Tests:** an approved photo is queued and a waiting one isn't; hide sends `deleted`; results batches always go before photo files; a 413 or network error retries later; originals deleted only after live confirms; a live server without `photos` capability gets no photo kinds.

*As built (gallery part):* migration `020_photo_sync.sql` makes `sync_outbox` again with `photo` in its kinds (SQLite can't change a CHECK; `legacy_alter_table` keeps the other tables' triggers pointing at it, and the AUTOINCREMENT counter is carried over so change ids keep growing), adds `photos.live_files_at`, and adds triggers: a photo's shown columns, its car tags, an entry's car photo or "No photo tags", and the club's photo settings each note the photo. The outbox notes every photo of a published event; `photoData` in `domain/sync/wire.js` decides when it is read whether live shows it (photos on and not `never`; an event photo approved with `liveEvent`; a car photo with `liveVehicle`, still its entry's photo, and no opt-out; tags of opted-out entries left out), and anything else goes as removed. A whole send carries the photos live shows. The sender asks `hello` for the club's capabilities (again every 10 minutes while there is something to send, and on every pass while not known): photo changes go only to a server that lists `photos`; while that isn't known, that club's whole sends wait (one without its photos would take them off live) and the pass counts as failed; a server that says no gets its photo changes dropped and the club noted (`sync.noPhotos`), and its events go whole once it says yes. Photo files go after a pass whose results all went through, club by club, only while that club has no changes waiting (checked again before each file), for at most 5 s a pass: `POST /photos/missing` for a page of candidates, then `PUT` one file at a time, and `live_files_at` is set once live holds both files. `sendToLive: after-event` sends files once the event's day has ended (records go anyway; live shows a photo once its files are in). `507` stops that club's files for an hour, other failures back off from 2 s to 10 minutes; either shows on the event's live card (`photoMessage`). A new key or **Send everything again** asks live afresh which files it holds. A file missing from this computer (a restore from `.axtbak`) is skipped until RM restarts. Not done yet, waiting for live L21: the photo backup sender (originals and private copies), clearing local originals once live holds them (`original_on_live_at`), and **Fetch photos from live** after a restore.

*As built (photo backups, after live L21):* migration `021_photo_backups.sql` adds `photos.backup_at` (live's photo backups hold every file of the photo) and `photo_backup_removals`, filled by a trigger when a backed-up photo's record goes (deleted, or cleared a week after it was rejected; no foreign key, since a club's removal deletes its photos while the trigger runs). **Every file of each approved or hidden photo** goes to the backups (original, display copy and thumbnail), public or not, rather than only private photos' copies as planned: a restore then needs only the backups, never the public gallery, for about 15% more space. Waiting photos wait, since they may still be rejected. Saved car photos (no event) go too. Backups need the photos to be on and **Send to live** not `never`, a club key and `photo-backups` in `hello` (independent of `photos`), and go after the pass's public files, in the same 5 s of photo time, only while the club has no changes waiting: removals first (`DELETE`, skipped when another of the club's photos still has the file, as a saved car photo copies the bytes), then `PUT /photo-backups/<sha256>` one file at a time. Once all of a photo's files are in, `backup_at` and `original_on_live_at` are set and, with **Keep originals until they are on live** (the default), the local original goes (`original_file` cleared; the zip and views fall back to the display copy). An original that arrives after its photo was backed up clears `backup_at`, so it goes too. `507` waits an hour and shows on the event's live card ("photo backup space… full"); other failures back off like public files. A new key clears `backup_at` and the removals. **Fetch photos from live** is on the Backups page, under each club's cloud backups (install owner, `backups.manage`): `GET /clubs/:id/photo-fetch` counts the files of backed-up photos missing here, `POST` (202) fetches them one at a time in the background (`services/photoFetch.js`), checks each against its fingerprint and writes it back under its own name; a file live no longer has counts as failed, and an unreachable live or refused key stops the run with its message. Originals already cleared here stay on live only. Not done: a site-wide view of photo backup space on live, and fetching cleared originals back on demand.

*Follow-up (Copilot review after the merge):* which club on live the backups belong to is now taken from `hello` (its address, kept per club in settings as `photoBackupLiveClub:<id>`), not from the club saved with the key, so a key pasted by hand or a disconnect and relink is judged too: the same club keeps `backup_at`, another club clears it. Originals already deleted here then stay only in the old club's backups (the count is logged); the new club's backups get the display copies and thumbnails. A file taken off live is also forgotten by the sender, so a later photo with the same bytes sends it again, and the Backups card stops polling once it is gone.

### P13.8 — Docs
`docs/photos.md` (setting up photos, the QR sign, approving, privacy and a sample notice), in the docs site sidebar and `docs/README.md`; `docs/features.md` Photos section; feature-parity rows (new IDs, rm had none); CHANGELOG.
*As built:* `docs/photos.md` covers the settings, car photos, uploads (sign, Photo PIN, Photographer), Check photos, where photos are kept, live.axti.me (gallery, private backups, Fetch photos from live) and privacy with a sample waiver notice (not legal advice). `docs/features.md` already described each photo screen where it sits (phases 13.2 to 13.7), so it links the guide rather than adding a separate section. Feature-parity rows PH-01 to PH-08.

---

## Done when
- [ ] A car photo taken at registration shows on Tech and the Car Queuer within a second, with the network unplugged.
- [ ] An open upload waits for approval, an approved photo shows in the public gallery, and a Photographer's shows at once.
- [ ] No uploaded file keeps GPS or other Exif data (checked by test on fixtures with GPS).
- [ ] Nightly backups stay the same size with 2 GB of photos present.
- [ ] Approved photos reach live.axti.me during the event without delaying any results batch.
- [ ] Photo upload on a Pi 4 costs under 50 ms of server time per file and no extra memory per photo beyond the file.

## Decisions (Chris, 2026-12-12)
1. **Who uploads event photos:** a setting: anyone at the event (default, with approval) or only with a Photo PIN.
2. **Who approves:** club admins, event admins and the new Photographer PIN role, whose own uploads need no approval. A setting can turn approval off.
3. **Where photos show:** approved photos on RM at the event; settings for event photos and car photos on live; a setting turns photos off altogether.
4. **Car-number tags with a per-entry opt-out:** yes.
5. **Minors and consent:** the sample notice now; a "Minor" flag only if a club asks.
6. **Storage on live:** Cloudflare R2.
7. **When photos go to live:** when results are idle (default), a setting.
8. **Keep originals:** yes.
9. **When to build:** now.
10. **Photo credit:** yes, when the uploader typed a name.

Still open, settled while building: live's per-club quota (50 GB suggested, rm-live's side) and whether drivers can later download originals of photos of their car.
