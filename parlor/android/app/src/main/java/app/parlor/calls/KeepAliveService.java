package app.parlor.calls;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/**
 * Keeps Parlor alive in the background so its connection to the server stays
 * open and an incoming call can ring, and so a call in progress keeps its
 * microphone and camera when the person switches to another app.
 *
 * Android freezes apps shortly after they leave the screen, and silences the
 * microphone of an app that is not visible. A foreground service, with its
 * visible notification, is how an app asks to keep running; declaring the
 * microphone and camera types for the length of a call is how it keeps those.
 * The service stops when Parlor is swiped away from recent apps.
 */
public class KeepAliveService extends Service {

    static final String EXTRA_IN_CALL = "inCall";

    private static final String CHANNEL_STATUS = "status";
    private static final int NOTIFY_STATUS = 1;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        boolean inCall = intent != null && intent.getBooleanExtra(EXTRA_IN_CALL, false);

        NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        manager.createNotificationChannel(new NotificationChannel(
                CHANNEL_STATUS, getString(R.string.channel_status), NotificationManager.IMPORTANCE_MIN));

        PendingIntent open = PendingIntent.getActivity(
                this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new Notification.Builder(this, CHANNEL_STATUS)
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(getColor(R.color.brand))
                .setContentTitle(getString(inCall ? R.string.in_call_title : R.string.ready_title))
                .setContentText(getString(inCall ? R.string.in_call_text : R.string.ready_text))
                .setContentIntent(open)
                .setOngoing(true)
                .build();

        if (Build.VERSION.SDK_INT < 34) {
            // Older Android takes the types from the manifest.
            try {
                startForeground(NOTIFY_STATUS, notification);
            } catch (RuntimeException e) {
                stopSelf();
            }
            return START_NOT_STICKY;
        }

        // Android 14+ wants the types named, and only allows the microphone and
        // camera ones while the matching permission is granted.
        int types = ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE;
        if (inCall && granted(Manifest.permission.RECORD_AUDIO)) {
            types |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
        }
        if (inCall && granted(Manifest.permission.CAMERA)) {
            types |= ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA;
        }
        try {
            startForeground(NOTIFY_STATUS, notification, types);
        } catch (RuntimeException first) {
            try {
                startForeground(NOTIFY_STATUS, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            } catch (RuntimeException second) {
                // Android would not let the service run in the foreground. Parlor
                // still works; it just rings only while it is on screen.
                stopSelf();
            }
        }
        return START_NOT_STICKY;
    }

    private boolean granted(String permission) {
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        stopSelf();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
