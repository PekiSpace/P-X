package cz.peki.px;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.widget.Toast;

import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Stahování v aplikaci jako služba v popředí (Android 10+): běží dál i po přepnutí do jiné aplikace
 * nebo zhasnutí displeje. Soubor jde do složky Stažené (Download); dokud není celý, je v MediaStore
 * jako nedokončený (IS_PENDING) a při chybě nebo zrušení se smaže – nezůstane rozbitý kus.
 * Soubory se stahují jeden po druhém; v oznámení je průběh a tlačítko Zrušit.
 */
public class DownloadService extends Service {
    private static final String CHANNEL = "downloads";
    private static final String ACTION_CANCEL = "cz.peki.px.DOWNLOAD_CANCEL";
    private static final int ID_PROGRESS = 1;

    private final ExecutorService exec = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final AtomicInteger pending = new AtomicInteger();
    private final AtomicInteger nextId = new AtomicInteger(100);
    private volatile boolean cancel;
    private NotificationManager nm;

    /** Spustí stažení (volá se z aplikace v popředí). */
    static void start(Context c, String url, String name, String mime, String cookies, String ua, String referer) {
        Intent i = new Intent(c, DownloadService.class)
                .putExtra("url", url)
                .putExtra("name", name)
                .putExtra("mime", mime)
                .putExtra("cookies", cookies)
                .putExtra("ua", ua)
                .putExtra("referer", referer);
        c.startForegroundService(i);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Stahování", NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_CANCEL.equals(intent.getAction())) {
            cancel = true;
            return START_NOT_STICKY;
        }
        String name = intent == null ? null : intent.getStringExtra("name");
        // startForeground musí přijít hned po každém spuštění, i když se jen řadí do fronty
        Notification n = progress(name == null ? "Stahování" : name, -1, -1);
        if (Build.VERSION.SDK_INT >= 29) startForeground(ID_PROGRESS, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        else startForeground(ID_PROGRESS, n);
        if (intent == null || intent.getStringExtra("url") == null) {
            if (pending.get() == 0) stopAll();
            return START_NOT_STICKY;
        }
        pending.incrementAndGet();
        Intent job = new Intent(intent);
        exec.execute(() -> {
            try {
                run(job);
            } finally {
                if (pending.decrementAndGet() == 0) main.post(() -> {
                    if (pending.get() == 0) stopAll();
                });
            }
        });
        return START_NOT_STICKY;
    }

    /** Android 15+: služba typu dataSync má denní limit – stahování se ukončí jako zrušené. */
    @Override
    public void onTimeout(int startId, int fgsType) {
        cancel = true;
    }

    private void stopAll() {
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        exec.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    // ------------------------------------------------------------------ stažení jednoho souboru

    private void run(Intent j) {
        cancel = false;
        String name = j.getStringExtra("name");
        String mime = j.getStringExtra("mime");
        ContentResolver cr = getContentResolver();
        Uri out = null;
        HttpURLConnection con = null;
        try {
            con = connect(j.getStringExtra("url"), j.getStringExtra("cookies"), j.getStringExtra("ua"), j.getStringExtra("referer"));
            long total = con.getContentLengthLong();
            if (mime == null || mime.isEmpty()) {
                String ct = con.getContentType();
                mime = ct == null ? "application/octet-stream" : ct.split(";")[0].trim();
            }
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            v.put(MediaStore.MediaColumns.IS_PENDING, 1);
            out = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            if (out == null) throw new IOException("soubor nejde vytvořit");

            long done = 0, lastShown = 0;
            try (InputStream in = con.getInputStream(); OutputStream os = cr.openOutputStream(out)) {
                if (os == null) throw new IOException("soubor nejde otevřít");
                byte[] buf = new byte[64 * 1024];
                int r;
                while ((r = in.read(buf)) != -1) {
                    if (cancel) throw new InterruptedIOException("zrušeno");
                    os.write(buf, 0, r);
                    done += r;
                    long now = SystemClock.uptimeMillis();
                    if (now - lastShown > 700) {
                        lastShown = now;
                        nm.notify(ID_PROGRESS, progress(name, done, total));
                    }
                }
            }
            if (cancel) throw new InterruptedIOException("zrušeno");
            if (total > 0 && done < total) throw new IOException("spojení se přerušilo");

            v.clear();
            v.put(MediaStore.MediaColumns.IS_PENDING, 0);
            cr.update(out, v, null, null);
            finished(name, out, mime);
        } catch (Exception e) {
            if (out != null) {
                try {
                    cr.delete(out, null, null);
                } catch (Exception ignored) {
                }
            }
            boolean cancelled = cancel || e instanceof InterruptedIOException;
            failed(name, cancelled ? null : e.getMessage());
        } finally {
            if (con != null) con.disconnect();
        }
    }

    /** Spojení s přesměrováním (i mezi http a https, to HttpURLConnection samo neudělá). */
    private static HttpURLConnection connect(String url, String cookies, String ua, String referer) throws IOException {
        for (int hop = 0; hop < 8; hop++) {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(20000);
            c.setReadTimeout(30000);
            // bez komprese – jinak není známá velikost a průběh
            c.setRequestProperty("Accept-Encoding", "identity");
            if (cookies != null && !cookies.isEmpty()) c.setRequestProperty("Cookie", cookies);
            if (ua != null) c.setRequestProperty("User-Agent", ua);
            if (referer != null && referer.startsWith("http")) c.setRequestProperty("Referer", referer);
            int code = c.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                if (loc == null) throw new IOException("přesměrování bez adresy");
                url = new URL(new URL(url), loc).toString();
                continue;
            }
            if (code >= 400) {
                c.disconnect();
                throw new IOException("server vrátil " + code);
            }
            return c;
        }
        throw new IOException("moc přesměrování");
    }

    // ------------------------------------------------------------------ oznámení

    private Notification progress(String name, long done, long total) {
        PendingIntent cancelPi = PendingIntent.getService(this, 0,
                new Intent(this, DownloadService.class).setAction(ACTION_CANCEL), PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_download)
                .setContentTitle(name)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .addAction(new Notification.Action.Builder(null, "Zrušit", cancelPi).build());
        if (total > 0) {
            b.setProgress(1000, (int) (done * 1000 / total), false);
            b.setContentText(size(done) + " z " + size(total));
        } else {
            b.setProgress(0, 0, true);
            b.setContentText(done > 0 ? size(done) : "Stahuje se…");
        }
        return b.build();
    }

    private void finished(String name, Uri uri, String mime) {
        Intent open = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        int id = nextId.getAndIncrement();
        PendingIntent pi = PendingIntent.getActivity(this, id, open, PendingIntent.FLAG_IMMUTABLE);
        nm.notify(id, new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_download)
                .setContentTitle(name)
                .setContentText("Staženo do složky Stažené")
                .setContentIntent(pi)
                .setAutoCancel(true)
                .build());
        main.post(() -> Toast.makeText(this, "Staženo: " + name, Toast.LENGTH_SHORT).show());
    }

    private void failed(String name, String why) {
        String text = why == null ? "Stahování zrušeno" : "Stažení se nepovedlo (" + why + ")";
        nm.notify(nextId.getAndIncrement(), new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_download)
                .setContentTitle(name)
                .setContentText(text)
                .setAutoCancel(true)
                .build());
        main.post(() -> Toast.makeText(this, text + ": " + name, Toast.LENGTH_SHORT).show());
    }

    private static String size(long b) {
        if (b < 1024) return b + " B";
        if (b < 1024 * 1024) return (b / 1024) + " kB";
        return String.format(java.util.Locale.ROOT, "%.1f MB", b / 1048576.0).replace('.', ',');
    }
}
