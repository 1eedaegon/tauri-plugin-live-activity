# Android integration and verification

The Android adapter requires API 26 (Android 8) or newer. The plugin's Android library compiles against SDK 37
itself, and asks the host app to compile against API 36 or later (`compileSdk = 36`, its AAR metadata's
`minCompileSdk`, since 1.4.1; before it, a host on the Android Gradle plugin 9 below 37 stopped at
`checkDebugAarMetadata`). The host app sets its own target SDK and supplies its usual Tauri Android project. Build
the app's Rust library with NDK r28 or later: Android 17 warned that a library built with NDK 27.3 is not aligned to
16 KB pages, and did not with NDK 30. Register the Rust
plugin and grant the Tauri command permissions, as the [usage guide](usage.md#install) shows.
The plugin manifest merges `POST_NOTIFICATIONS` and `POST_PROMOTED_NOTIFICATIONS` and
liveupdate's three receivers, which are not exported: one for button taps, one for
dismissals and one that posts [a scheduled start](#a-scheduled-start) when its alarm fires. The
library sets an alarm for such a start and for nothing else. The plugin installs no foreground
service, network client, custom `RemoteViews` or job scheduler. A foreground service for the
`foreground` placement is the app's own ([A foreground service](#a-foreground-service)).

Every activity, template or layout, runs on the [`liveupdate`](https://crates.io/crates/liveupdate)
crate, driven by the Android backend of the [`liveactivity`](https://crates.io/crates/liveactivity)
crate, of which the plugin is an adapter. Rust owns request validation, fallback selection,
idempotency, revisions, limits, retry, terminal states and reconciliation. The plugin's Android
library carries liveupdate's own Android adapter, copied from the crate
(`node --experimental-strip-types tools/sync-liveupdate.ts`, which a test checks; the copy only renames liveupdate's `R` to
the plugin's): a framework adapter with seven bounded operations, which stores Rust's receipts,
posts and cancels notifications, observes them, and drains the taps and dismissals its
receivers stored. The plugin's own Kotlin is the permission commands, the folder of the app's files, a
channel that wakes Rust when an event is stored, and a watch of the app's activities that hands liveupdate the
intents which open the app from a notification ([Opened](#opened)). Kotlin implements no lifecycle and draws no layout of its own, and it reads the notification settings through liveupdate's adapter alone.

Set `bundle.android.minSdkVersion` to `26` or higher in `tauri.conf.json`;
`npx tauri-plugin-live-activity setup` does this, and sets `minSdk` in an existing
`gen/android` project. Tauri's Jackson dependency fails before plugin initialization
below API 26. The host also
needs a WebView compatible with its Tauri/frontend JavaScript; the API 26 emulator's
stock WebView 58 is too old. See the [boundary evidence](android-coverage.md).

## Display and permissions

Call `requestPermissions('notifications')` after a user action. Android
13+ can show the notification dialog. A first denial can remain `prompt` when
Android allows another request; a repeated denial after an observed rationale is
`settingsRequired`. Tauri also caches cancelled dialogs as denied. When that cache
cannot distinguish cancellation from an external permanent denial, the adapter
returns `unknown` and permits an explicit request retry. A blocked channel with
runtime permission already granted returns `settingsRequired`. Promotion is controlled by
Android settings, so requesting `promotion` returns its current state and does not
pretend to display a runtime permission dialog: `notApplicable` below Android 16, `granted`
when the settings allow promoted notifications, `settingsRequired` otherwise, which is also a channel set to
Minimized. For that state, `openPromotionSettings()`, from the person's tap, asks Android for its screen of the
app's Live Updates
(`android.settings.MANAGE_APP_PROMOTED_NOTIFICATIONS`, Android 16), or for the app's notification settings before,
through liveupdate's adapter. It resolves once Android was asked, which drops the request while the app is not in
the foreground; read `checkPermissions()` again when the page is back in view. It needs the grant
`live-activity:allow-open-promotion-settings`, which `setup` adds.

The dialog needs an Activity, so the permissions are the plugin's Kotlin and not liveactivity's.
What they rest on, whether notifications and promotion are allowed, the plugin reads from
liveupdate's adapter, the `capabilities` that `getCapabilities` reads too, and nowhere else:
`notifications` is `granted` exactly when liveupdate may post. The first such read creates
liveupdate's channel, as `getCapabilities` does; for an app that targets Android 12L or lower,
Android 13 shows its own dialog when an app creates its first channel.

Progress uses a standard Android notification and timers use the system countdown
chronometer. liveupdate's channel, `liveupdate-rs.v1` ("Live updates"), starts at low importance; an update that
alerts posts on its alert channel, `liveupdate-rs.alerts.v1` ("Live update alerts", high importance). The names and
descriptions that the system's settings show are liveupdate's strings, which the plugin's library carries in
`res/values/strings.xml`: an app overrides them in its own, `src-tauri/gen/android/app/src/main/res/values/strings.xml`
and a `values-<language>` folder for each language, with `liveupdate_channel_name`, `liveupdate_channel_description`,
`liveupdate_alert_channel_name` and `liveupdate_alert_channel_description`. A channel that exists takes the new name
at the next post, and keeps what the person set of its importance.
Users retain control of channel importance and visibility. Updates request
`onlyAlertOnce`, and notification clicks open the host app, or the URL of `layout.url` or of a
presentation's `openUrl` where the device offers `links`. Template (v1) activities
have no actions; layout (v2) activities can, see [Buttons](#buttons).

On Android 16+ the adapter checks `canPostPromotedNotifications()` and channel
importance above `IMPORTANCE_MIN`, then requests
promotion with the documented boolean notification extra. It avoids the framework
builder convenience method that first requires API 36.1. Older OS builds can
ignore unknown extras safely. The result reads `FLAG_PROMOTED_ONGOING` from
`NotificationManager.activeNotifications`; a request is never counted as proof
that the OS promoted it. `fallback: 'none'` rejects a start when promotion is
unavailable before posting. The OS can still decline or subsequently remove
promotion. An observed `notPromoted` result includes `nativeLiveActivity` in
`degradedFeatures`. Notification permission denial is always an error.

`end` supports `immediate` and `default`, both removing the Android notification. The `after` policy
keeps the last content on screen, no longer ongoing, until its time, where the device offers `delayedEnd`;
elsewhere it returns `UNSUPPORTED_FEATURE` before removal.

## Ordering, dismissal, and recovery

Rust serializes commands with a process lock. Each activity has a random
UUID handle and dedicated `(tag, id)` pair. No hash-based notification identifier
allocation or `cancelAll()` is used. A duplicate start compares the original start
request, even after later updates. Revisions increase monotonically; equal content
is idempotent, conflicting content is rejected, and terminal handles never update
a replacement activity with the same application key.

Notification posting is asynchronous. An accepted request is persisted before
posting with `awaitingObservation`; its returned state can be `unknown`. Ordered
subsequent updates are allowed, but an older OS snapshot cannot overwrite the
accepted revision. `list()` reconciles the OS snapshot. Once observed, removal becomes
`dismissed`. Template activities need no Kotlin deletion receiver: Rust derives dismissal
from the adapter's current notification observations. A missed native notification query is not treated as confirmation
that a pending request was shown. Native visibility remains `unknown`, because
posting cannot prove that the user saw the notification.

The thin adapter stores Rust's receipts verbatim in app-private SharedPreferences, including
the original request and last accepted snapshot so idempotence survives process recreation.
Do not put credentials or secrets in activity text. At most 32 nonterminal records
and the latest 128 terminal records are retained. An evicted terminal handle
returns `NOT_FOUND`. Corrupted stored or owned notification metadata returns a
native error instead of being silently discarded. Native extras alone never grant
ownership to an unknown or evicted handle. Identity is committed before posting,
so process recovery reconciles only existing durable records. A write-ahead
posting-required flag means a known posting failure or failed follow-up metadata
write stays retryable; an identical retry attempts posting the same handle again.
A crash between persisting and posting can leave a pending `unknown` receipt;
explicitly end that
handle before restarting if it never becomes observable.

This storage key is new in 0.4.0. End running template activities before upgrading from a
release that used the former Kotlin lifecycle (0.3 and earlier); old receipts are not imported, and
Android can otherwise leave an old notification posted. Layout receipts are unchanged.

## Layout activities (contract v2)

`startLayout`, `updateLayout`, `endLayout` and `listLayout` work on Android with the
rules of the [request contract](request-contract.md#request-contract-v2-layout), checked
in Rust as on every platform. A notification cannot draw a layout, so the liveactivity
crate, on which the plugin runs, projects the lock screen tree onto one of liveupdate's
schema-v2 presentations, and liveupdate keeps the lifecycle, the receipts and the
notification. What liveupdate does not keep, the layout request and its latest values,
liveactivity stores under liveupdate's id in the file the plugin names,
`tauri-live-activity/layouts.json` of the app's private files; it forgets an activity once
liveupdate no longer lists it.

The lifecycle has the public guarantees of v1: an idempotent start compares the whole start
request (`android` included) and answers `CONFLICT` for another request under a running
key, `STALE_REVISION` for a lower revision, `CONFLICT` for the same revision with other
values, `NOT_FOUND` for an unknown, ended or dismissed id, tombstones after a swipe or an
end, `UNSUPPORTED_FEATURE` for `after` where the device does not offer `delayedEnd`, and
liveupdate's limits (32 active records and 128 tombstones, templates and layouts together). An
update must keep the keys and value types of the start. The record carries the layout snapshot
the app sent, not the projection.

The template of a notification is fixed when it is posted, so liveactivity chooses it from
the tree, conditions aside, and keeps it for the generation: the first `progress` gives
liveupdate's Progress style, else the first `timerText` Timer, else two or more texts
BigText, else Standard. It walks the tree in document order (`children` order, depth
first) with the current values and the `if`/`unless` conditions applied:

| Layout | Notification |
| --- | --- |
| first shown `text` | title, cut to 120 code points; the app's name when the layout shows no text, because a notification without a title cannot be promoted |
| second shown `text` | the status line, cut to 240; with `BigTextStyle` for a BigText template. Without a second text the status is the chip text, then the title |
| first shown `progress` | the progress bar, clamped to 0..1; 0 while the node is hidden |
| first shown `timerText` | the chronometer: counting down to `end`, or up from `start` with `countsDown: false`; the tree's first timer while it is hidden. Beside a progress it is the clock in the header, where the device offers `chronometer` |
| up to three `button`s, `link`s and `toggle`s, in document order | actions, titled with the first shown text inside the node (cut to 64), or with the label of the first node inside that has a text, then the node's own label. A `link` opens its URL; a `toggle` has a check mark before its title while its value is on |
| `layout.url` | the URL a tap on the notification opens, where the device offers `links` |
| a shown `symbol`, `path`, `gauge`, `custom`, `spacer`, `divider` or asset `image` with an `accessibility` label or value | a text in its place among the texts, from the label, the value, or both |
| first `image` with a `file` source | large icon: the PNG that `writeImage` wrote, when it is at most 1024 pixels a side and 1 MiB; nothing when it is missing |
| `android.visibility` | lock screen visibility: `public`, `private` (also when absent) or `secret` |

Texts inside an action only label it. A button, link or toggle without a title, a fourth action or
with an `actionId` that is taken, a second progress or timer, a timer under a Progress template where
the device has no `chronometer`, and every other shown node are left out and named once in
`degradedFeatures` as `layout.<type>` (for example `layout.symbol`, `layout.spacer`, a third text as
`layout.text`, an asset image or a second file image as `layout.image`, a custom view as
`layout.custom`). Among the other names, `layout.ifStale` is listed when a node has `ifStale`, since
Android draws the layout as it is while fresh; `layout.transition` for a shown node with a
`transition`; and `layout.privacy` for a shown node with `privacy` when `android.visibility` is
`public`. `layout.island`, `layout.small`, `layout.styles`, `layout.background` and `layout.keyline` are
added when the request has them: a notification draws no styles, so a bound color changes nothing on
Android, and `small` is iOS's, for a paired Apple Watch and CarPlay, so nothing of it is drawn
([A watch and a car](usage.md#a-watch-and-a-car)). A node
hidden by its condition is not listed. liveupdate's own `nativeLiveActivity` comes first. The list is
computed from the current values, so it can change with an update.

The status chip text (`setShortCriticalText`, API 36+) is the percentage (`65%`) when a
progress shows and no timer. With a timer it is left out so that the chip shows the
chronometer, and text alone gives none. `writeImage` writes to `tauri-live-activity/images`
in the app's private files (`filesDir`); liveupdate reads the icon from there. Nothing on
Android draws a custom font, an asset image or a custom view.

A snapshot may say what Android shows in Android's own terms instead: an `android` content with
a title, a status and one of liveupdate's presentations (a progress with segments and points,
metrics, the chip text, actions with icons). It replaces the projection for that snapshot, its
record lists nothing of the layout in `degradedFeatures`, and a tap on one of its actions comes
through `on_action` like a button's; an action with `openUrl` opens its URL and sends no tap. A
snapshot may have another notification style than the activity's first where the device offers
`styleChange`; elsewhere a content of another style answers `UNSUPPORTED_FEATURE`.
`getCapabilities().androidPresentation` reports which styles the device draws and which members it
offers ([usage](usage.md#android-content)).

An update's `alert` alerts again where the device offers `alert`; elsewhere the update is silent and
the record names `alert` in `degradedFeatures`. Android alerts with the sound of its channel, so a
`sound` is not played, and the record names `alert.sound`.

Layouts with a `progress`, and contents of the `progress` style, are posted on Android 16. The adapter
the plugin carries is liveupdate 0.7.1's, which does not call the method that only Android 17 has. Below
Android 16 liveupdate posts the plain bar, as the progress template does on every Android.

What a device shows of a content follows its Android version, by liveupdate's account:

| Shown as | From | Before it |
| --- | --- | --- |
| A promoted Live Update | Android 16 | An ongoing notification, with the fallback `notification` |
| A `progress` style's segments, points and icons | Android 16 | A plain progress bar |
| The status chip's `shortCriticalText` | Android 16 | Not shown |
| A `metric` style | Android 17 | The numbers and the texts as lines under the status, and the first stopwatch or countdown as the clock in the header (liveupdate 0.7.0; before it the title and the status alone). A decimal has at most two fraction digits, as Android 17 writes it, and what rounds to nothing is `0` (liveupdate 0.7.1; 0.7.0 wrote every digit). `metricStyle` is false there |
| Semantic colors of a segment, a point and a metric | Android 17 | Not shown |
| Samsung Now Bar | Android 17, One UI | Not shown |
| The unlock before the tap of an action with `authenticationRequired` | Android 12 | The tap of a locked device is dropped (liveupdate 0.4.4; before it the tap was taken at once), and the person taps again after unlocking. An action that opens a URL starts the app, for which Android asks on every version |

A timer whose clock is more than 14 days old is refused from Android 15 ([A scheduled start](#a-scheduled-start)
has the rule): Android would show nothing of such a notification and tell the app nothing. Measured on an
Android 16 emulator before liveupdate refused it: a time 13 days ago shows, one 15 days ago does not.

### The adapter and a watch

The plugin's Android library carries liveupdate's adapter as source, of the liveupdate version in `Cargo.lock`,
so the crate and the adapter are always of one version: what liveupdate says of a crate and an AAR of two
versions does not arise here. Two of its files are new with liveupdate 0.7.0. `MetricFallback` draws the metrics
below Android 17. `WearOngoing` puts a watch's Ongoing Activity into a notification, on a watch below Wear OS 7 whose
app has `androidx.wear:wear-ongoing`: the library compiles against that dependency and does not bring it, as
liveupdate's own AAR does not, and its consumer rules keep R8 quiet in an app without it. A Tauri app does not
run on a watch ([usage](usage.md#wear-os)), so none of this code runs today, and the capability
`wearOngoingActivity` is false. So is what liveupdate 0.7.1 adds for a watch: where the adapter offers the
Ongoing Activity, it cancels a shown notification that carries one before it posts one without, because a watch
shows the icon until the notification is cancelled. A notification that a foreground service holds cannot be
cancelled, and keeps its icon until the activity ends. An adapter that offers none cancels nothing, which is
every phone.

What a phone can do for a watch is ask to keep an activity off it (liveupdate 0.9): `android: { localOnly: true }`
of a start, or `localOnly: true` in an Android content's presentation, posts with `setLocalOnly(true)`, which asks
Android not to bridge the notification to a paired watch. Set it on the start: an update that sets it later does
not take back a copy that a watch has. The capability `localOnly` says whether the adapter offers it; where it does not, such
a start or update answers `UNSUPPORTED_FEATURE` and posts nothing. It is a request, and Galaxy Wearable does not
honour it: on liveupdate's Galaxy Watch4 a notification that is not ongoing reached the watch with it too.

Or it can send the activity there (liveupdate 0.11): `android: { watchMirror: true }` of a start, or `watchMirror:
true` in an Android content's presentation, posts a second notification of the activity, the mirror, that is not
ongoing, so a watch's bridge takes it; the activity's own stays on the phone, and the phone lists the mirror too,
quietly, on a channel of its own (`liveupdate_watch_channel_name`, `liveupdate_watch_channel_description`). Beside
`localOnly` it is `INVALID_INPUT`. The capability `watchMirror` says whether the adapter offers it; where it does not,
such a start or update answers `UNSUPPORTED_FEATURE` and posts nothing.

Since liveupdate 0.12.2 the mirror comes with the summary of its group, under the tag
`liveupdate-rs-watch-group:<id>` beside the mirror's `liveupdate-rs-watch:<id>`, local-only and never alerting.
Without it Android 16 grouped the lone mirror again about three seconds after its post and posted it once more, so
a Galaxy watch vibrated twice for one revision that alerts. The summary goes with the mirror: at its cancel, at a
person's dismissal and when the adapter finds the activity gone. An app or a test that lists the notifications by tag
finds both.

Since liveupdate 0.12.3 the end of a mirrored activity takes the mirror away before it posts the last content, which
is the activity's own alone and is not local-only. Galaxy Wearable bridges a local-only notification too (above), and
until 0.12.3 the watch showed the mirror's last content beside the activity's.

What the watch shows is the watch's and its bridge's; this project has not seen it on a watch. liveupdate measured
on a worn Galaxy Watch4:

- Galaxy Wearable holds back a quiet update of the mirror, so the watch shows the start and each revision with
  `alert: true`, not the revisions between them.
- A mirrored activity posts two notifications for each revision, and three at its start and at each revision that
  alerts. Android drops an app's posts above about five a second, so a mirrored activity takes fewer revisions a
  second than one that is not.

Stored events that this version does not know are passed on: liveupdate reads an event of a kind it does not
know for its activity, and the plugin reports it as `live-activity://unknown` (`onUnknown`, Rust
`UNKNOWN_EVENT`). Such an event is one that a later version of the plugin stored, as after the app went back to
an earlier version. liveupdate stores its receipts in at most 1,000,000 bytes at a start and at an update: ended
activities go for the room, the oldest first, and a start or an update for which the live ones alone leave none
is `SYSTEM_LIMIT`.

The notification keeps what a Live Update needs, as liveupdate posts it: ongoing, a title,
a system style, no custom views, not colorized, not a group summary, liveupdate's
low-importance channel (`liveupdate-rs.v1`) and a content intent that opens the app, or the URL of
`layout.url` or of the presentation's `openUrl` where the device offers `links`.
Promotion is requested when the settings allow it; `fallback: 'none'` fails the start with
`UNSUPPORTED_FEATURE` otherwise.

## Buttons

Each projected action of a button, a link or a toggle becomes a notification action. A button's action
carries an immutable `PendingIntent` to liveupdate's `LiveUpdateActionReceiver`, which is not exported.
The receiver stores the tap in liveupdate's durable event queue (the newest 128) and calls the listener
that the plugin registered (`LiveUpdateEvents.setListener`), which wakes a thread of the plugin
(`live-activity-events`). That thread drains `LiveUpdate::events()`, adds the `activityKey` of a known
activity, drops a tap on an action id that neither the activity's layout nor an Android content it has
shown declared, and hands each tap to the handlers of `on_action` on the plugin's actions thread, never
the main thread, so a handler may call the plugin. The thread drains once more when the plugin starts,
so a tap stored while the app did not run arrives when it does.

A toggle's tap has `on`: the state the person asked for, the other one than the value of the activity's
latest snapshot, read when the tap is handed over. A link's action sends no tap; it opens its URL
([Links](#links)).

The dismissal of a notification is stored and drained the same way, and the plugin reports it as the
state `dismissed` (`live-activity://state`, `onState`). Each state that an activity has when the plugin
looks is reported once: `active`, `stale`, `ended` and `dismissed`, for templates and layouts alike. The
events thread also wakes at an activity's stale time, so `stale` arrives while the app runs. `list` and
`listLayout` reconcile both with the notifications Android shows.

When the app's process was killed, a tap starts the process and runs liveupdate's receiver,
which stores the tap; Android starts no activity for it, so the Tauri runtime is not
loaded. The tap reaches `on_action` when the Tauri runtime starts in a later process, for
example because the user opens the app. An action that must work without the app's UI,
such as a recording toggle handled by a foreground service, needs a native target in the
host app; the plugin does not provide one.

A process without an activity is another case. A Tauri app's process ends some seconds after its last activity
does, unless the app prevents that exit (`RunEvent::ExitRequested`). In those seconds, and in a process that the
app kept, Tauri cannot hand a call to the plugin's Kotlin side: wry needs one of the app's activities for it and,
through 0.57.2, panics while there is none ("no available activity"). The plugin catches that panic: the calls of
its Rust API that go to the Kotlin side, as a start, update or end of a valid request and every list do, answer
`NATIVE_ERROR` then, and its thread that drains lives on. A tap that liveupdate stored meanwhile reaches
`on_action` with the next one once the app has an activity again, or in the next process. A build with
`panic = "abort"` ends at that panic, which the plugin cannot catch. wry no longer panics there from its next
release on ([tauri-apps/wry#1938](https://github.com/tauri-apps/wry/pull/1938), merged on 2026-11-18): Tauri's
call then answers an error, which the plugin answers with `NATIVE_ERROR` as well. Whether a process that was
kept shows the page again is Tauri's and the app's: the demo, made to prevent its exit, showed an empty window
when it was opened again.

## Links

A layout's `url` is what a tap on the notification opens, and each `link` node is an action that opens its
URL. Both need no Kotlin in the app, only one of its activities that declares the URL's scheme: liveupdate
opens a URL with `ACTION_VIEW` inside the app's own package, so the activity needs an intent filter for it:

```xml
<activity android:name=".MainActivity" android:exported="true">
    <intent-filter>
        <action android:name="android.intent.action.VIEW" />
        <category android:name="android.intent.category.DEFAULT" />
        <data android:scheme="myapp" />
    </intent-filter>
</activity>
```

A URL has a lowercase scheme, and it is none of `intent`, `content`, `file`, `javascript`, `data` and
`android-app`. Without such an activity a layout's links are left out and named (`layout.url` and
`layout.link` in `degradedFeatures`), and a tap opens the launch activity. A content whose URL no activity
opens is `INVALID_INPUT`, and nothing is posted.

### Opened

The person opened the app from a notification of an activity: the notification itself, or an action that
opens a URL. The plugin's library hands the intent of each opening to liveupdate (`LiveUpdateEvents.opened`):
the intent an activity is created for, and each one that brings a running activity forward, so an app writes
no Kotlin for it. liveupdate stores the opening with the activity and the action, and the events thread reports
it as `live-activity://opened` (`onOpened`, Rust `OPENED_EVENT`) with the activity's id and key. The action is
absent when the person tapped the notification itself; otherwise it is `link:<n>` for the nth `link` of the
lock screen tree, or the id of an action of an Android content. The URL itself reaches the app as any deep
link, through the activity that declares its scheme.

Two things make an opening reach the page whatever state the app was in:

- The library watches the app's activities from the start of the process, through a provider in its manifest
  (`OpeningsProvider`, with the authority `<applicationId>.live-activity-openings`; it holds no data). Tauri
  loads a plugin only once its Rust has started, and Android delivers the intent that brings back an app whose
  process it had ended before that. An activity that Android creates again from its saved state gets the intent
  of its first creation again; that one is not counted a second time. The watch hears new intents through
  AndroidX, which Tauri's activity is built on.
- The plugin keeps each opening until a page has handed it to a handler. The opening that launched the app is
  drained when the plugin starts, before the page has loaded, so `onOpened` asks for what waits when it
  subscribes ([Usage](usage.md#starts-states-and-permission-changes)).

What Android hands out again is not an opening. An activity that Android creates anew from its saved state, and
one that it starts when the person brings the app back from the recent apps, get the intent of the activity's
first creation, marks and all: the watch leaves both out. It cannot tell an app that Android starts again after a
crash in the foreground, where there is neither a saved state nor a flag; an opening may then be counted twice.
The watch runs in the app's main process: an activity that the manifest puts in another process is not watched.
Do not remove the provider from the merged manifest (`tools:node="remove"`): nothing else hands the intents over.

## Resources that a request names

A `smallIcon`, a `largeIcon` or an action's `icon` of `{ kind: 'resource', value }` names a drawable or mipmap of
the app by its name, which the library looks up when it posts. A release build that shrinks resources keeps what
code and layouts refer to, and a name in a request is neither: the resource is removed, and a start or an update
that names it answers `INVALID_INPUT` (seen on a Galaxy S23 with an app whose release build shrinks resources).
Keep each such resource in `src-tauri/gen/android/app/src/main/res/raw/keep.xml`:

```xml
<resources xmlns:tools="http://schemas.android.com/tools"
    tools:keep="@drawable/ic_ride,@mipmap/ic_launcher" />
```

A file under the app's files (`{ kind: 'appFile' }`) is not a resource and needs nothing.

## A foreground service

A start with `android: { placement: 'foreground' }` asks for the notification to be the one that a foreground
service of the app holds, so that the service shows no second one. The service, its type and its permission
are the app's; the plugin's library declares none. The service attaches the activity's notification with
`LiveUpdateForeground.attach(service, foregroundServiceType)`, which answers false when no activity holds the
placement, and the app's `LiveUpdateForeground.setListener` stops the service when the notification is released
(an end). One running activity holds the placement at a time: a second is `SYSTEM_LIMIT`. A device that does not
offer `foregroundPlacement` answers `UNSUPPORTED_FEATURE`. Without a service the notification is an ordinary one.

A service that may run before the activity starts, or after it ends, keeps a notification of its own with
`LiveUpdateForeground.attachOr(service, type, fallbackId, fallback)`: the activity's while one holds the placement,
its own under `fallbackId` otherwise, so that Android always has one within seconds of the start; when the activity
ends the service shows its own again and stays in the foreground (liveupdate 0.8).

A service leaves the foreground with `LiveUpdateForeground.detach(service)`, not with its own `stopForeground`.
Android may drop a service's post of the notification after a burst of posts; the library then posts it through the
service again 1.2 s later, up to three times (liveupdate 1.1.2). Before Android 10 the library cannot tell that a
service called `stopForeground` itself, and may put such a service back in the foreground within those seconds.

## A tap that runs your own code

A button can run a service, a foreground service or a receiver of the app at once, with no screen, from the lock
screen and while no process of the app runs, as a Live Activity runs an App Intent (liveupdate 0.8): a recorder's
Record, a player's Pause. A layout's start names the target of a button or a toggle by its action id, and an
Android content's action names its own:

```ts
android: { visibility: 'public', targets: { record: { kind: 'foregroundService', component: 'com.example.RecorderService', action: 'com.example.RECORD' } } }
// or, in a content: actions: [{ id: 'record', title: 'Record', target: { kind: 'broadcast', component: 'com.example.RecordReceiver' } }]
```

`kind` is `service`, `foregroundService` or `broadcast`; `component` a class of the app's package (two or more Java
identifiers joined by dots); `action` the intent's action, if any. The component is declared in the app's manifest
(`src-tauri/gen/android/app/src/main/AndroidManifest.xml`), not exported, and in the app's process; one that Android
does not resolve so is refused with `INVALID_INPUT`, and so is every update of an activity that names one that an
update of the app removed: name another target, or none (liveupdate 0.8.1). A key of `targets` must be the `actionId` of a button or toggle
of the lock screen tree, and a device without `getCapabilities().androidPresentation.actionTargets` answers
`UNSUPPORTED_FEATURE`. The component takes the tap first:

```kotlin
override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val tap = LiveUpdateActions.take(this, intent) // records it as handled, so that the queue does not act on it
    if (tap != null && !tap.withheld) toggleRecording() // tap.activityId, tap.actionId
    return START_STICKY
}
```

Below Android 12 a locked device sends the tap of an action that asks for the unlock without asking: `take` answers
it `withheld`, and the component must not act on it. The tap reaches the app as `onHandled` (`live-activity://handled`,
Rust `HANDLED_EVENT`), not as `onAction`. Code of the app that wants every stored event as it is stored adds a
listener of its own, `LiveUpdateEvents.addNativeListener { event -> … }`, which takes nothing from the queue: the one
of `setListener` is the plugin's, and replacing it stops the plugin's events.

A service that runs its own Rust while Tauri has not started, as one that a target started with the app closed,
builds a client of the same activities from the raw pointers of its JNI entry, with the plugin's names for the
files:

```rust
// In the service's JNI entry, with `env` and its `context: JObject`, off the main thread.
let vm = env.get_java_vm()?;
// SAFETY: the process's VM, and a context that is valid on this thread for the call.
let client = unsafe {
    tauri_plugin_live_activity::native::client_from_raw(
        vm.get_raw().cast(), context.as_raw().cast(), files_dir, "Recorder", false,
    )
}?;
let record = tauri_plugin_live_activity::native::block_on(client.update_layout(update))?;
```

`files_dir` is `context.getFilesDir()`, the name is Tauri's `productName`, and the last argument the plugin's
`android.samsungNowBar`. While Tauri runs in the same process, its commands are the way: two clients of one store do
not see each other's writes at once.

## A scheduled start

A start with `scheduled` is stored at once and begins at its time. liveupdate's adapter sets an alarm for it, and
its receiver, `LiveUpdateStartReceiver`, posts the notification from what was stored. The app does not have to
run, and neither Rust nor a web view is loaded for it. The receiver is in the plugin's manifest: an app writes
nothing for a scheduled start.

Two things are the app's to declare, in its own manifest
(`src-tauri/gen/android/app/src/main/AndroidManifest.xml`). The plugin's library declares neither.

- **A start on the minute.** Without the permission for exact alarms Android chooses the moment: late by up to
  three quarters of the wait, ten minutes at most while the device is awake and an hour while it dozes. With it
  the start is at its time, and `getCapabilities().androidPresentation.exactStart` is true. From Android 14 the
  permission is off until the person allows it under "Alarms & reminders". `USE_EXACT_ALARM` is for alarm and
  calendar apps only, by Google Play's policy. When the person takes the permission back while a start waits,
  Android removes the exact alarm and stops the app: the start then begins by the inexact alarm that the library
  sets beside the exact one, from 0.9.0 (liveupdate 0.4.1). With 0.8.0 no alarm was left, and the activity began
  when the app next ran.

  ```xml
  <uses-permission android:name="android.permission.SCHEDULE_EXACT_ALARM" />
  ```

  Android has no dialog for this permission. `openExactAlarmSettings()` opens the setting for the app, which
  lists it only with the line above, and resolves when the person is back, with the capabilities as they are
  then; a start that already waits gets its exact alarm at that moment. Where the permission is there already it
  opens nothing: all that the person could do in the setting is take it back. That is so on a new install on
  Android 12 and 13, where the person can take it back later. Which screen opens is the device's: a Galaxy S23
  with Android 17 opened the app's own, and a Galaxy Note10 with Android 12 (One UI 4.1) the list of all apps,
  where the person finds the app by its name.
  [Using the plugin](usage.md#scheduled-and-transient-starts) has the call and its errors.

- **A start that survives a restart of the device.** Android drops alarms when the device restarts and when the
  person force-stops the app. The activity then begins late, when the app next runs. To have the alarms set
  again after a restart, declare the receiver for it:

  ```xml
  <uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />

  <receiver
      android:name="io.github.eedaegon.liveupdate.LiveUpdateStartReceiver"
      android:exported="false">
      <intent-filter>
          <action android:name="android.intent.action.BOOT_COMPLETED" />
      </intent-filter>
  </receiver>
  ```

While the app's process runs, the plugin's thread asks liveupdate at the start time, as it does at a stale time,
so the activity begins then, also where the alarm would be late. An activity that must not appear late is the
app's to end: compare the time with the clock at launch.

liveupdate followed the alarms on the emulators of Android 16 and 17, with a package that targets API 36
([its notes](https://github.com/1eedaegon/liveupdate-rs/blob/main/docs/testing.md)). With exact alarms a start
began within a second of its time, awake and in Doze. Without them, a start 45 seconds ahead began 32 seconds
late, and one 20 minutes ahead 5 minutes late while the device was awake and 15 minutes late in Doze. After a
restart with the receiver declared, the alarms were set again 84 seconds after the device was up; an update of
the app kept them; a force stop removed them until the app ran again. An app that nobody had opened, on a device
that did not charge, had its inexact alarms put off: its start did not begin in the ten minutes it was watched.
[Android coverage](android-coverage.md#a-scheduled-start-080) has what a phone showed with the plugin.

A content whose header clock (a timer, or a chronometer of a content) is more than 14 days old is refused with
`INVALID_INPUT` from Android 15 on, at a start, a scheduled start, an update and when a service attaches:
Android would not show it. Android asks that a Live Update appears only when its activity is imminent,
and mostly for activities the person started: schedule the start of something they asked for, not a reminder.

## Samsung Now Bar

One UI decides on its own whether a Live Update appears in the Now Bar. What follows was
read from the system files of a Galaxy S23 on One UI 9 (Android 17) and seen on that
phone; nothing here comes from a Samsung developer document, because none was found.

Two surfaces differ. The Now bar settings list (Settings > Lock screen and AOD > Now bar
> Live notifications > See all) holds only apps on Samsung's allow-list. The Now Bar pill
on the lock screen and the status bar chip appear for an app outside the list only while
the user's developer option below is on, and only for a notification that Android
counts as a promotable Live Update.

What the app can do:

- Post a valid Live Update: ongoing, with a title, the standard, BigText, Progress or
  (API 37) Metric style, no custom views, not colorized, not a group summary, a channel
  above `IMPORTANCE_MIN`, a content intent that opens an activity, and the promotion
  request. The plugin does this and merges `POST_PROMOTED_NOTIFICATIONS` into the
  manifest.
- Opt in to One UI's text extras in the plugin configuration:

  ```json
  { "plugins": { "live-activity": { "android": { "samsungNowBar": true } } } }
  ```

  Layout notifications then carry, through liveupdate's Samsung mapping,
  `android.ongoingActivityNoti.style` = 1 (an `Int`), `primaryInfo` (`CharSequence`) and
  `nowbarPrimaryInfo` (`String`) with the title, and `secondaryInfo` and
  `nowbarSecondaryInfo` with the status line, or with the status chip text when there is no
  second text. With the developer option on, the pill then shows the body
  instead of the chip text. On One UI 9 the style extra does not cancel the developer
  option. Reports from One UI 8.5 (Android 16) say that it does there; that was not
  checked in code or on a device, so the plugin sends the extras on Android 17 (API 37)
  and later only. Template (v1) activities never carry them. The plugin never sends the
  undocumented `automation` extras, which show the pill under another app's name.
- Add `<meta-data android:name="com.samsung.android.support.ongoing_activity"
  android:value="true" />` to the app's `<application>`. It does nothing unless Samsung
  has listed the package; it is needed only if Samsung lists it without the `RON` flag.
  The plugin does not add it.
- Know what the extras cost. With them, One UI 9 draws a card of its own for the notification, in the shade and
  under the status bar chip: the title and the status line, with no bar of a progress and none of the
  notification's actions. A button, a switch or a link of the layout cannot be tapped there; a tap on the card
  opens the app (`onOpened` without an action). Without the extras the same notification is drawn as Android
  draws it, with its bar and its actions, and its chip shows the title. Seen on a Galaxy S23 with the developer
  option on, with the demo's Switch and Link examples, and for the bar with its Progress example
  ([Android coverage](android-coverage.md#the-bar-of-a-layout-0102)); whether an app on Samsung's list is drawn
  differently is not known. liveupdate's own look at a Galaxy S23 on 2026-11-19 saw the same: with the extras the
  Now Bar and its card show the two lines with the app's icon and no bar, and without them a promoted activity is
  in the Now Bar with its bar once it is opened. An activity that needs its bar or its actions on a Galaxy leaves
  the option off.
- Read the developer option with `Settings.Secure.getInt(resolver,
  "enable_notification_nowbar_test", -1)` (-1: absent). An app cannot change it.

What only Samsung can do: put the app on its allow-list, which decides the Now bar
settings list and the per-app switch there. The list is built into the firmware and
Samsung's servers can replace it. No manifest entry, extra, category, channel
importance, installer or permission adds an app, and the developer option does not
either. Samsung reviews apps; no public way to apply was found.

What only the user can do:

- Turn on the developer option "Live notifications for all apps"
  (`Settings.Secure enable_notification_nowbar_test` = 1; reported in Korean as "모든 앱의
  실시간 정보 보기", not checked against Samsung's own strings). It is off by default and a
  One UI update may turn it off again. It shows the pill and the chip for every app with a
  promotable Live Update; it does not add the app to the settings list.
- Allow lock screen notifications (Settings > Notifications > Lock screen notifications)
  and, for the app, notifications on the lock screen with their content shown.
- On One UI 9, Good Lock's QuickStar "Ongoing Chip" option can hide the status bar chip.

The chip and the card are held back while the app's own activity is in front; whether
the lock screen pill is too was not confirmed. The plugin changes none of these settings
and does not read them.

## Pushes from the app's server

liveupdate 0.12's push path starts, updates and ends a layout activity from a data message of the app's server,
while the app may not run: the server sends the liveactivity crate's `push::Message` to `{ "type": "fcm", "token": … }`,
FCM HTTP v1 delivers the message's data member `liveupdate.layer`, and liveupdate's `LiveUpdatePush.handle` hands it to
liveactivity's native entry in the app's library, which runs it as `startLayout`, `updateLayout` or `endLayout` of the
key, with the layouts the plugin keeps under `Context.getFilesDir()`. The backend writes `liveactivity/push.json`
there when the app runs, so that a process that a message started finds the plugin's files: let the app run once
after it installs the plugin before a push arrives, or the push answers `NATIVE_ERROR`. The server's side is
[liveactivity's server pushes](https://github.com/1eedaegon/liveactivity-rs/blob/main/docs/server-push.md).

The app takes three steps, which the plugin cannot take for it:

1. The plugin's feature `android-push`, which puts the native entry in the app's library:

   ```toml
   [dependencies]
   tauri-plugin-live-activity = { version = "1.0", features = ["android-push"] }
   ```

2. A messaging service of the app's, Firebase Messaging's or another provider's, that hands each data message to
   liveupdate first. It runs in the app's main process, and the Kotlin class `LiveUpdatePush` is in the plugin's
   Android library:

   ```kotlin
   import com.google.firebase.messaging.FirebaseMessagingService
   import com.google.firebase.messaging.RemoteMessage
   import io.github.eedaegon.liveupdate.LiveUpdatePush

   class PushService : FirebaseMessagingService() {
       override fun onMessageReceived(message: RemoteMessage) {
           if (LiveUpdatePush.handle(this, message.data)) return
           // The app's own messages.
       }

       override fun onNewToken(token: String) {
           // Send { type: "fcm", token } to the server, beside the keys of the activities it pushes to.
       }
   }
   ```

3. In `gen/android/app/src/main/AndroidManifest.xml`, the service and the meta-data that names the app's Rust
   library as `System.loadLibrary` takes it (`app_lib` in a new Tauri app, the `[lib] name` of `src-tauri/Cargo.toml`),
   so that a process that a message started loads it:

   ```xml
   <application>
       <meta-data android:name="io.github.eedaegon.liveupdate.LIBRARY" android:value="app_lib" />
       <service android:name=".PushService" android:exported="false">
           <intent-filter>
               <action android:name="com.google.firebase.MESSAGING_EVENT" />
           </intent-filter>
       </service>
   </application>
   ```

A push that lands while the app runs is handled in the app's own process, one call after another with the app's
calls: liveactivity holds one lock of the process over the plugin's layouts, and the revision rule decides between a
push and an update of the same key (the older one answers `STALE_REVISION`, in the app's call or in the push's
`code`). That holds while there is one process and one copy of liveactivity: leave the service in the main process,
with no `android:process`, and let the meta-data name the library that links the plugin, the app's own.

A message without liveupdate's members is the app's: `handle` answers `false`. What each push did, taken or refused,
is stored as an event, which the plugin reports as `live-activity://pushed` (`onPushed`, Rust `PUSHED_EVENT`) when it
drains the stored events, and a start, an update or a replace that was taken, after it, also as
`live-activity://started` or `live-activity://updated` when the plugin's store holds the activity. A push that replaces
the layout is reported with the command `replace` where the device offers `androidPresentation.pushReplace`
(liveupdate 1.1), and as an `update` elsewhere. FCM delivers a message at least once: a start that comes again after its activity ended
answers that activity. The capabilities say what the device's liveupdate offers (`androidPresentation.push`,
`pushLayer` and `pushReplace`), and `push` reads `supported` only where `pushLayer` is true and the app built the feature. The plugin's
consumer rules keep `LiveUpdatePush`'s and `LiveUpdateBridge`'s names for R8, as liveupdate's own do.

The demo has this wiring (`PushService.kt`, its manifest, the feature in `src-tauri/Cargo.toml`) and turns Firebase on
when its `google-services.json` is there ([the demo's README](../examples/demo/README.md)). Through it, on an Android 16
emulator (API 36), FCM data messages sent with liveactivity 1.1's `push::Fcm` started, updated and ended a layout
activity: 48 pushes, all of them drawn, removed or changed. From FCM's answer to the change in the notification the
median was 0.3 to 0.5 s while the app's process lived, and 4.1 to 4.7 s when FCM had to start it (`am kill` before each
push, no force-stop), the end of an activity included. Not run: a phone, Doze and the standby buckets, high priority,
a token that changes, and `onPushed` in the page. A force-stopped app gets no FCM message at all. Those times were
taken with plugin 1.1.0 and liveactivity 1.1.0; with plugin 1.3.0 and liveactivity 1.2.2 the same emulator showed a
start, an update and an end to a running app, and a start and an end to an app whose process was gone.

## Plugin configuration on Android

`android.samsungNowBar` is the only option that Android reads. `receipts` has no effect
on Android yet: liveupdate stores its records in full in an app-private preferences file,
and the plugin its layouts and values in `tauri-live-activity/layouts.json`.

## Reproduce validation

From the repository root, with the Android SDK and a running emulator:

```sh
source tools/mobile-env.sh
cargo fetch
./tests/android/gradlew -p tests/android -PliveActivityCoverage=true \
  :live-activity:testDebugUnitTest \
  :live-activity:connectedDebugAndroidTest \
  :live-activity:lintDebug \
  :live-activity:coverageVerification
```

The isolated Gradle harness compiles the actual plugin against Cargo's downloaded
Tauri 2.12.5 Android sources. It is not a mock Tauri implementation. The JVM tests cover
what the plugin's own Kotlin decides: the notification permission's state over what Android
and Tauri answer, and the permissions over what liveupdate's adapter observes. The
instrumented tests (`NativeBridgeTest`) run on an emulator or a phone: liveupdate's bounded
protocol through the plugin's command, with a real notification posted, observed and
cancelled, the plugin's permissions beside what the adapter observes, a tap on an action
through its PendingIntent, which wakes the event sink and drains through the bridge, and every
Android content of `tests/fixtures/android/contents.json` posted and read back from the
notification that Android holds. JaCoCo
line coverage of the plugin's own classes must reach 80%; liveupdate's copied adapter is
left out, since liveupdate tests it. The report is under
`android/build/reports/jacoco/coverageReport`. The lifecycle, the layout projection and the
Samsung extras are tested where they live, in the liveactivity and liveupdate crates; the
fixtures of both contract versions by this repository's Rust and node tests. The plugin's
Android transport in Rust (`src/android.rs`) is compiled for Android alone and runs in no host
test: the full Tauri demo exercises JavaScript → Rust → Kotlin.

Verify a built demo's merged minimum SDK with:

```sh
node --experimental-strip-types tests/android/verify-min-sdk.ts "$ANDROID_HOME/build-tools/37.0.0/aapt" \
  examples/demo/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
```

The pictures of the demo's notification in the documents are an emulator's, taken by
`tests/android/screens.ts`: [the demo's README](../examples/demo/README.md#the-pictures) has the command. The
one of the Now Bar is a phone's.

## Research sources

- [Tauri mobile plugin development](https://v2.tauri.app/develop/plugins/develop-mobile/)
- [Tauri notification plugin source](https://github.com/tauri-apps/plugins-workspace/blob/v2/plugins/notification/android/src/main/java/NotificationPlugin.kt)
- [Android Live Update requirements](https://developer.android.com/develop/ui/views/notifications/live-update)
- [Android notification runtime permission](https://developer.android.com/develop/ui/views/notifications/notification-permission)

Emulators do not reproduce Samsung One UI/Now Bar, lock-screen policies of every
vendor, or physical-device battery/background limits. Those remain separate
checks before claiming a specific Galaxy device is verified.
