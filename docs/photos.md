# Photos

AXti.me RM can keep two kinds of photo for an event. **Car photos** are taken at registration, check-in or tech, so volunteers can recognise a car in the queue. **Event photos** come from anyone at the event, on their own phones over the event Wi-Fi. Approved photos show on RM's results screens and, if you want, on live.axti.me. Nothing needs the internet except the copy to live.

Photos are off until a club turns them on.

## Turning photos on

Open **Club settings** and find the **Photos** card. Tick **Use photos**, then choose:

| Setting | What it does | Default |
|---|---|---|
| **Who can upload event photos** | **Anyone at the event**, or **Only with the Photo PIN** | Anyone at the event |
| **Approve photos before they show** | Photos from people without a role wait until someone approves them. Photographers' photos and car photos never need approval. | On |
| **Volunteers' event photos show without approval** | A signed-in volunteer's photos skip the check. | On |
| **Show event photos on live.axti.me** | Approved event photos go to the club's live results pages. | On |
| **Show car photos on live.axti.me** | Car photos go too. They can show licence plates and people, so this starts off. | Off |
| **Send photos to live.axti.me** | **When results have nothing to send** (during the event, never ahead of results), **After the event**, or **Never** | When results have nothing to send |
| **Keep full-size originals on this computer** | **Until they are on live.axti.me** (then RM deletes its copy, see below), or **Always** | Until they are on live.axti.me |

If you turn approval off while anyone can upload, the card warns you: anything sent from the event Wi-Fi shows at once.

## Car photos

With photos on, **Registration**, **Driver check-in** and **Tech** have a camera button on each car. It opens the phone's camera. The thumbnail then shows on the Check-in list, the Car Queuer, the Time Keeper queue and the Cone Counter tiles, so volunteers can spot the car, and tapping it opens it larger, to retake or remove it. To keep car photos off those event screens, untick **Show car photos on event screens** on the Photos card in Club settings (on by default); the desks that take car photos still show them.

A member's car can keep its photo from one event to the next, so nobody takes it again:

- On the member's page (**Members**, then the member), each car has an **Add photo** tile. Take or choose a photo and it's saved on the car straight away. Tap the photo to see it larger, replace it or remove it. A car you've just added or changed gets its photo once you save the member.
- At an event, **Use for this car next time** (on the larger photo) keeps that photo on the member's car.

Their next entry with that car (same year, make, model and color) starts with the saved photo, whether it's registered at the desk, imported from a CSV file or carried to the next day of a multi-day event. Past events keep their own copies when the saved photo changes.

A driver can ask to keep their car off public pages. On their entry (Registration or Check-in), tick **Driver asks to keep the car photo off public pages**: their car photo stays off public pages and live.axti.me, and tags of their car on event photos are hidden. Volunteers still see the car photo.

## Event photos

**Send photos** on the event home opens the upload page. People pick several photos or take one, tag the cars in them by car number, add a caption and a name for the credit, and tick that the photos may be shown. They see each photo's progress, then whether it is waiting, shown or not used.

Uploads work on the event's day only. Each phone can send 50 photos an hour, at most 2 GB of photos can wait for approval per event, and RM stops taking event photos when its disk has less than 2 GB free (car photos still work).

### The photo sign and the Photo PIN

On the **Worker PINs** page, **Print the photo sign** prints a sign with a QR code that opens the upload page. Put it by registration or the grid.

With **Only with the Photo PIN**, make a PIN for the **Photo PIN** role on the same page. The sign's QR code then carries the PIN, so people who scan it go straight in, and anyone else is asked for it.

### The Photographer

The **Photographer** is an event-day role with its own PIN. Their photos show at once, and they can check other people's photos. After signing in, their home is **Check photos**.

## Checking photos

**Check photos** is for club admins, event admins and the Photographer. It lists waiting photos first and updates as new ones arrive.

- Tick several and press **Approve**, or open one to approve, hide or reject it.
- Fix a photo's caption, credit and car tags.
- **Block this uploader** rejects that person's waiting photos and stops their phone sending more to this event.
- Rejected photos are deleted after a week. Hiding a photo takes it off RM's screens and off live.axti.me at the next send.
- **Download all** gives a zip of the event's approved photos as full-size originals. **Download smaller** gives the display copies. Event staff also get the car photos, named by car number and class.

## Where photos are kept

Photos are in a `photos` folder beside your data, **not** in backups, so nightly backups stay small. A busy event can be about 2 GB of photos with originals. They're kept safe in other ways:

- **USB live backup:** the drive gets a `photos` folder too, and a restore from it brings the photos back. See [Backup and restore](backup-restore.md).
- **The event zip** from Check photos.
- **live.axti.me**, when the club is connected (below).

## Photos on live.axti.me

With the club connected to live.axti.me (Club settings, **Live results online**) and an event published, approved photos go to the event's live page with the results. The photos only go out when there are no results waiting to be sent, so results never slow down. If the club's photo space on live is full, the event's live card says so.

RM also keeps a private copy of every approved photo on live: the full-size original, the display copy and the thumbnail. These are encrypted and never shown on any page. Once live has them, RM deletes its own copy of the original, unless **Keep full-size originals** is **Always**. The photos themselves stay on this computer. A photo you delete in RM is deleted from live too.

**After restoring a backup on another computer**, the photo records come back but not the files. The **Backups** page shows how many photo files aren't on this computer, under the club's cloud backups. Press **Fetch photos from live** to get them back.

## Privacy

- Phones never send location. RM removes GPS and other hidden data from every photo before keeping it, and checks that each file is a real photo.
- People are never named on a photo. A car tag shows the car number and class; a driver's name only appears through their car on that event's results.
- Uploaders give a name for the credit only if they want to. RM asks for no email or phone number.
- Before sending, uploaders tick "Photos I send may be shown on the club's results pages, and I took them or may share them."
- On live.axti.me anyone can **Report** a photo (they're in it, or it shouldn't be shown), and the club's admins can hide or delete it there.

### A sample notice for your waiver

Many clubs add a line to their event waiver or entry form. You could use something like this, and have your club's own advisers check it (this is not legal advice):

> Photos taken at this event, by the club or by participants, may be shown on the club's results pages and on live.axti.me. Photos are tagged by car number only, never by name. To keep your car photo and tags off public pages, ask at registration. To have a photo taken down, ask any event admin, or use Report on the photo on live.axti.me.

If your club needs consent for minors in photos, ask in the project's issues: a "Minor" flag on entries is planned only if clubs need it.
