# Connecting an app to AXti.me RM

How the AXti.me iPhone and iPad app, or any other client on the event Wi-Fi, finds AXti.me RM and learns what it can do. It covers discovery, the first call after connecting, and the status updates that follow. Everything here is public on the local network: it holds nothing that isn't on the event home page or the results.

## Finding RM on the Wi-Fi
RM advertises a Bonjour (DNS-SD) service while it listens on every network address:

| Field | Value |
|---|---|
| Service type | `_axtime._tcp` |
| Instance name | `AXtime RM on <computer name>` |
| Host and port | `axtime.local` and the port RM listens on (5181 unless changed); a backup computer (below) answers `axtime-standby.local` instead |
| TXT record | `v=<RM version>`, `api=/api/v1`, `iid=<install tag>`, `role=single`, `primary` or `standby` |

Once two computers are paired as main and backup, their records live 120 s instead of 4500 s, so a computer that dies drops out of your list quickly. Label or hide a `role=standby` entry, and confirm the role with `GET /api/v1/connect` before trusting it.

An app that can't browse Bonjour, or a network that blocks multicast, can still connect by address: the QR code on the event home page, `http://axtime.local:5181`, or the computer's IP address with port 5181.

## The first call: `GET /api/v1/connect`
Public, never cached. It answers which RM this is, what it supports, and the live event:

```json
{
  "app": "axtime-rm",
  "version": "3.0.0",
  "api": "/api/v1",
  "capabilities": ["worker-pin-login", "streams:queue", "streams:runs", "streams:results", "cones", "queue", "tech", "live-status", "entry-codes", "car-photos", "event-photos", "queue-check", "timer-status", "announcements", "backup-computer"],
  "liveEvent": {
    "id": 12,
    "name": "Event 3",
    "date": "2027-04-18",
    "club": { "id": 1, "name": "Home Club", "shortName": "home" },
    "sessions": 2,
    "currentSession": 1,
    "currentRunGroup": { "id": 4, "name": "Red", "color": "#d32f2f" },
    "liveSync": { "status": "up_to_date", "liveUrl": "https://live.axti.me/home/event-3" }
  },
  "publicDemo": false,
  "timer": { "state": "connected", "garbled": false, "battery": { "A": 8, "Z": 6 } },
  "role": "primary",
  "term": 0,
  "peers": [{ "name": "Spare laptop", "url": "http://192.168.4.21:5181", "role": "standby" }]
}
```

- `capabilities` only grows: a name is added when an app-visible feature lands and is never renamed or removed. Hide a feature when its name is missing, since that RM is older.
- `liveEvent` is `null` when no event is live.
- `publicDemo` is `true` on a public demo server such as demo.axti.me ([public-demo.md](public-demo.md)): made-up data, sign-in with the event PINs only (password sign-in and photo uploads are refused), and the demo starts over after its last heat and at midnight, which signs everyone out (the event is made again, often with the same id). Show that it's a demo. Older RMs leave it out.
- `timer` is the timing hardware (capability `timer-status`; older RMs leave it out). `state` is `disabled` (timing hardware is off: show nothing), `stopped` (someone disconnected it), `connecting`, `connected`, `reconnecting` (the port can't be opened; RM keeps trying), `replaying` (a recording plays as if the timer sent it) or `error` (it needs setting up). `garbled` is `true` while a connected timer sends data RM can't read (wrong interface, speed or cable). `battery` holds TLink sensor battery levels, 1 to 9 (3 or less is low), or `null`. It is `null` on an RM with no timing hardware support.
- `liveSync.status` says whether the event's results go to live.axti.me: `off` (not published, or live.axti.me is turned off on this computer), `paused`, `no_key` (the club isn't connected to live.axti.me yet), `waiting` (changes are queued and going out), `up_to_date`, `offline` (no internet) or `error` (live.axti.me refused them). `liveUrl` is the event's live.axti.me page once it's published, otherwise `null`.

- `role`, `term` and `peers` (capability `backup-computer`; older RMs leave them out) say whether this RM is paired with a backup computer. `role` is `single`, `primary` (the main computer) or `standby` (the backup computer, which copies the main one and refuses changes with `503`). `term` goes up each time a backup computer takes over: of two computers that both say `primary`, the higher term is in charge. `peers` is the other computer as this one last knew it. Once paired, a page on the local network (a local IP address or a `.local` name) may read it from a browser, preflight included, so a page on the other computer can ask; an unpaired RM sends no CORS headers.

### When the main computer stops
After a takeover the backup computer becomes the main computer, at a new address. An app that opened RM by `axtime.local` reconnects to the same name, which only the main computer answers. One connected by address does what RM's own pages do: when its socket has been down for about 10 seconds, it asks each peer's `GET /api/v1/connect`, and moves only to a peer that answers `role: "primary"` with a higher `term` than the computer it was on. A device never moves just because its computer stopped answering.

To stay signed in across the move, a signed-in app fetches `GET /api/v1/lan/handoff` every few minutes: `{ "pass": "…", "expiresAt": 1797000000000 }` (or `{ "pass": null }` on a computer that isn't a paired main computer). The pass works for 10 minutes and never past the sign-in itself. On the new main computer, `POST /api/v1/lan/handoff` with `{ "pass": "…" }` signs in as the same person or role (sets the `axt_sid` cookie); it is refused (`401`) on a computer that didn't take over, after it ran out, or the second time.

An app following a driver can use `liveSync` to pick where notifications come from: live.axti.me while the event is `up_to_date` or `waiting`, and RM's own `runs` stream otherwise.

## Realtime
Connect with socket.io 4 to the same address. Connections that send an `Origin` header must come from RM's own pages, so a native app sends none.

- `system:hello` arrives on connect: `{ version, serverTime, connect }`, where `connect` is the same object as `GET /api/v1/connect`.
- `system:status` arrives whenever that object changes (an event goes live, the run group changes, the live sync status changes, or the timer's state changes), with the new object. RM checks for changes every few seconds.
- Streams (`queue`, `runs`, `results` and more) are joined with `stream:join` and resynced by `seq`, as described in [conventions §6](../conversion/conventions.md).

## Signing in as a volunteer
- `GET /api/v1/events/<id>/worker-roles` lists the roles that have a working PIN for the event.
- `POST /api/v1/events/<id>/worker-login` with `{ "role": "cone_counter", "pin": "123456" }` (the PIN is always 6 digits) returns the session as an `axt_sid` cookie, which ends 12 hours after sign-in (24 for `time_keeper`) or when the PIN expires, whichever is sooner. `GET /api/v1/auth/me` then includes `sessionEndsInMs`, the time left.
- Every change goes through the HTTP API with `Content-Type: application/json`. Sockets only push from RM to the app.
- Cones: `PUT /api/v1/runs/<id>/cones` with `{ "delta": 1 }` or `{ "delta": -1 }` for a tap, `{ "station": 3, "cones": 2 }` for a station's count, or `{ "penalty": "dnf" }` (`""`, `dnf`, `off`, `rerun`) to set only the penalty without touching any station's cones.

## Entry codes (scanning a car label)
Every entry (a driver registered for an event) has a code, printed as a QR code on its car label and shown when the entry is edited in Registration. An app's camera, or a USB or Bluetooth scanner, reads it to queue that exact driver or open their check-in. The capability is `entry-codes`.

- **Format:** `AXT-<event id>-<entry id>-<check>`, for example `AXT-12-345-0A7QK` is entry (participant) 345 of event 12. The check is five letters or digits that RM works out from when the entry was made, so a label for a removed entry doesn't find a new entry that got its id. Every entry carries its code as `entryCode`, in the entry list and the registration stream; compare a scan with it rather than building codes yourself. Only capital letters, digits and `-`, so a keyboard-wedge scanner types it and presses Enter. Read it leniently: any case, and `-`, `:`, `_`, `/` or a space between the parts. The code holds no name or contact details.
- **Check the event first:** a code whose event id isn't the event in use is from another event (last week's label). Refuse it without asking RM.
- **Look it up:** `GET /api/v1/events/<id>/entry-code?code=AXT-12-345-0A7QK`, public like the entry list. With a role that sees the full entry list (Registrar, Worker Check-in, Tech Inspector and admins) `entry` is the full entry, as in `GET /events/<id>/participants`; otherwise it's the public one. `queuedRunId` is the driver's run waiting in line or on course, or `null`:

```json
{
  "code": "AXT-12-345-0A7QK",
  "full": false,
  "entry": { "id": 345, "firstName": "Avery", "lastName": "Driver", "carNumber": "12", "className": "SS", "runGroupId": 4, "carMake": "Mazda", "carModel": "MX-5", "carColor": "Blue", "isPlaceholder": false, "entryCode": "AXT-12-345-0A7QK" },
  "queuedRunId": null
}
```

- **Refusals:** `400` (`validation`) when the text isn't an entry code, `409` (`conflict`) when it's another event's, and `404` (`not_found`) when that driver isn't registered for this event (removed since the label was printed, or the check doesn't match). The `message` is ready to show.
- **Then:** queue with `POST /api/v1/events/<id>/queue` and `{ "participantId": 345 }` (Car Queuer), or check in with `POST /api/v1/participants/345/check-in` and `{ "value": true }` (check-in roles), as the web screens do. Don't queue a driver whose `queuedRunId` isn't `null`.

## Photos
RM keeps car photos (one per entry, taken at Registration, Worker Check-in or Tech) and event photos (sent by people at the event, shown once approved). The capabilities are `car-photos` and `event-photos`; the club's `photosEnabled` (in `GET /api/v1/clubs`) says whether photos are on. RM never decodes images, so the app makes the copies itself and sends JPEGs only:

| Copy | Longest side | Largest file |
|---|---|---|
| `display` | 2048 px | 2 MB |
| `thumb` | 480 px | 200 KB |
| `original` | 12000 px | 30 MB |

Strip the location and other metadata before sending (RM also drops metadata blocks it finds). A HEIC or PNG becomes a full-size JPEG for the original.

- **Start a photo:** `POST /api/v1/events/<id>/photos` with `{ "kind": "vehicle", "participantId": 345, "takenAt": 1765000000000 }` (Registrar, Worker Check-in, Tech Inspector, admins) or `{ "kind": "event", "participantIds": [345], "caption": "", "credit": "", "takenAt": … }` (anyone allowed to send event photos). Answers `201` with `{ "photo": { "id", "eventId", "kind", "status", "width", "height", "hasOriginal", "caption", "credit", "takenAt", "createdAt" } }`.
- **Send the files:** `PUT /api/v1/photos/<id>/display`, then `/thumb`, then `/original`. Each body is the raw JPEG with the header `X-AXTime-Upload: 1` (no JSON). The photo is finished once display and thumb are in: a car photo becomes the entry's `vehiclePhotoId` then (the registration stream sends the entry), and an event photo is approved or waits for approval. The original can follow later; a `507` means RM's disk is low.
- **Show a photo:** `GET /api/v1/photos/<id>/thumb.jpg`, `display.jpg` or `original.jpg`. A photo's files never change, so cache them for good. Entries carry `vehiclePhotoId` (`null` when there's none); staff also see `photoOptOut` ("No photo tags"): don't offer to tag that car in event photos.
- **Remove:** `DELETE /api/v1/photos/<id>`.
- **Event photo uploads:** `GET /api/v1/events/<id>/photo-upload` says whether uploads are on (`enabled`), need the Photo PIN (`needsPin`), are open now, need approval, and the limits. Without the PIN setting, `POST /api/v1/events/<id>/photo-sessions` with `{}` gives an upload session; with it, sign in with the Photo PIN as for any role (role `photo_uploader`). `GET /api/v1/events/<id>/photos?mine=1` lists this phone's own uploads.
- **Approval** (`photos.moderate`: club and event admins, Photographer): `GET /api/v1/events/<id>/photos?status=waiting` (or `approved`, `hidden`, `rejected`, comma separated), `PATCH /api/v1/photos/<id>` with `{ "status": "approved" }` (or `hidden`, `rejected`, and `caption`, `credit`, `participantIds`), and `POST /api/v1/events/<id>/photos/approve` with `{ "photoIds": [1, 2] }`.
- **Gallery:** `GET /api/v1/events/<id>/photos?public=1`, approved photos 60 at a time as `{ "items", "more" }` (`before=<last id>` for the next page, `car=<entry id>` for one car).

## Announcements
Short messages from the Time Keeper or an admin, such as "Blue group to grid". The capability is `announcements`.

- **Read:** `GET /api/v1/events/<id>/announcements` (public) answers `{ "items": [{ "id", "eventId", "text", "runGroupId", "runGroup", "at", "showUntil" }], "serverTime" }`, the newest 20, newest first. `runGroupId` is `null` when it's for everyone; otherwise `runGroup` is `{ id, name, color }`. Show one as news until `showUntil`, measured against `serverTime`, not the phone's clock; after that only in a list.
- **Live:** the public stream `announcements` sends `announcements:init`, then `announcements:update` with the whole list again whenever one is added or removed.
- **Write** (`timing.manage`: admins and the Time Keeper): `POST /api/v1/events/<id>/announcements` with `{ "text": "…", "runGroupId": null, "showMinutes": 30 }` (`text` up to 280 characters; `showMinutes` is 30, 120 or 720), and `DELETE /api/v1/announcements/<id>?at=<its at>` (404 if that id is now another message, which a restored backup can cause). The public demo refuses both.

## Who can be queued
An event can refuse cars that aren't ready (Event setup, **Who can be queued**). The capability is `queue-check`.

- `GET /api/v1/events/<id>` has `queueCheck`: `off` (anyone, unknown cars too), `registered` (no unknown car), `checked_in`, or `teched` (checked in and passed tech).
- For the queue roles (Car Queuer, Time Keeper, admins), `GET /events/<id>/participants` and the entry code lookup add `checkedIn` and `teched` to each entry, so an app can tag drivers it will refuse before they're tapped.
- A refused `POST /events/<id>/queue` answers 409 with a reason an app can act on, beside the message to show:

  ```json
  { "error": { "code": "conflict", "message": "Car 42 isn’t checked in yet. Send the driver to check-in.", "reason": "not_checked_in" } }
  ```

  `reason` is `not_registered`, `not_checked_in` or `not_teched`. Show the message; it isn't worth retrying.
- `{ "participantId": 345, "override": true }` (or with `unknown: true`) queues the car anyway. Only roles that run timing (Time Keeper and admins) may send it: a Car Queuer gets 403.

