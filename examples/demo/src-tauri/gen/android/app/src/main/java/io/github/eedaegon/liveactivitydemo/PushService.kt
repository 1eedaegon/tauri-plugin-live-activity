package io.github.eedaegon.liveactivitydemo

import android.content.Context
import android.util.Log
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import io.github.eedaegon.liveupdate.LiveUpdatePush

/**
 * Hands each data message to liveupdate, which starts, updates or ends a layout activity of the plugin's by it. The
 * demo has no server: its token goes to the log, from where a sender of liveactivity's `push` takes it as the target
 * `{ "type": "fcm", "token": … }`.
 */
class PushService : FirebaseMessagingService() {
  override fun onMessageReceived(message: RemoteMessage) {
    if (LiveUpdatePush.handle(this, message.data)) return
    Log.i(TAG, "A message that is not liveupdate's: ${message.data.keys}")
  }

  override fun onNewToken(token: String) {
    logToken(token)
  }

  companion object {
    private const val TAG = "LiveActivityDemoPush"

    /** Logs the installation's token, where the app has a Firebase project; without one, says so. */
    fun logCurrentToken(context: Context) {
      if (FirebaseApp.getApps(context).isEmpty()) {
        Log.i(TAG, "No Firebase project: put google-services.json in gen/android/app for pushes")
        return
      }
      FirebaseMessaging.getInstance().token
        .addOnSuccessListener(::logToken)
        .addOnFailureListener { Log.w(TAG, "No FCM token", it) }
    }

    private fun logToken(token: String) {
      Log.i(TAG, "FCM token: $token")
    }
  }
}
