package tv.lumen.app

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * Downloads a new APK published by the GitHub build and opens Android's installer.
 * The app checks GitHub's "latest release" itself (see web/src/updates.js).
 */
class Updater(private val act: MainActivity) {

    @Volatile private var busy = false

    /** Whether Android will let this app install updates (Fire TV: Developer options > Install unknown apps). */
    fun canInstall(): Boolean = Build.VERSION.SDK_INT < 26 || act.packageManager.canRequestPackageInstalls()

    private fun log(emit: (String, JSONObject) -> Unit, text: String) = emit("update", JSONObject().put("state", "log").put("text", text))

    /** mode: "auto" (Android's installer), "amazon" (system install screen), "downloader" (hand the link to the Downloader app). */
    fun install(url: String, mode: String, emit: (String, JSONObject) -> Unit) {
        report = emit
        if (mode == "downloader") {
            val ok = tryStart(Intent(Intent.ACTION_VIEW, Uri.parse(url)).setPackage(DOWNLOADER))
            log(emit, if (ok) "Opened Downloader with the update link" else "Downloader isn’t installed on this TV")
            if (!ok) emit("update", JSONObject().put("state", "error").put("msg", "Downloader isn’t installed. Install it from the Amazon Appstore, or turn on Install unknown apps for Lumen TV."))
            return
        }
        val ready = cached(url)
        if (ready.exists()) {                       // already downloaded in the background: straight to Install
            emit("update", JSONObject().put("state", "installing"))
            act.runOnUiThread { if (mode == "amazon") openSystemInstaller(ready, emit) else openInstaller(ready, emit) }
            return
        }
        if (busy) { waiting = mode; return }        // the background download finishes, then installs
        busy = true
        log(emit, "Permission to install updates: " + (if (canInstall()) "on" else "off"))
        Thread {
            try {
                val apk = fetch(url) { pct -> emit("update", JSONObject().put("state", "downloading").put("pct", pct)) }
                log(emit, "Downloaded ${apk.length() / 1024} KB")
                emit("update", JSONObject().put("state", "installing"))
                act.runOnUiThread { if (mode == "amazon") openSystemInstaller(apk, emit) else openInstaller(apk, emit) }
            } catch (e: Exception) {
                emit("update", JSONObject().put("state", "error").put("msg", e.message ?: "Download failed"))
            } finally {
                busy = false
            }
        }.start()
    }

    private var waiting: String? = null
    private fun dir() = File(act.cacheDir, "updates").apply { mkdirs() }
    private fun cached(url: String) = File(dir(), "lumen-" + Integer.toHexString(url.hashCode()) + ".apk")

    /** Downloads to a temporary file and only then names it, so a half download is never installed. */
    private fun fetch(url: String, progress: (Int) -> Unit): File {
        val apk = cached(url)
        if (apk.exists()) return apk
        dir().listFiles()?.forEach { if (it != apk) it.delete() }   // older builds' files
        val part = File(dir(), apk.name + ".part")
        download(url, part, progress)
        if (!part.renameTo(apk)) throw IllegalStateException("Couldn't save the update")
        return apk
    }

    /** Quietly downloads a new build in the background, so installing it later is one press. */
    fun prefetch(url: String, emit: (String, JSONObject) -> Unit) {
        if (cached(url).exists()) { emit("update", JSONObject().put("state", "ready")); return }
        if (busy) return
        busy = true
        Thread {
            var ok = false
            try { fetch(url) { }; ok = true } catch (e: Exception) { } finally { busy = false }
            if (ok) emit("update", JSONObject().put("state", "ready"))
            val m = waiting
            if (m != null) { waiting = null; act.runOnUiThread { install(url, m, emit) } }
        }.start()
    }

    private fun download(url: String, dest: File, progress: (Int) -> Unit) {
        var target = url
        var conn: HttpURLConnection? = null
        for (i in 0 until 6) {
            val c = URL(target).openConnection() as HttpURLConnection
            c.instanceFollowRedirects = false
            c.connectTimeout = 15000
            c.readTimeout = 30000
            c.setRequestProperty("User-Agent", "LumenTV")
            val code = c.responseCode
            if (code in 300..399) {
                target = URL(URL(target), c.getHeaderField("Location")).toString()
                c.disconnect()
                continue
            }
            if (code !in 200..299) { c.disconnect(); throw IllegalStateException("Server answered $code") }
            conn = c
            break
        }
        val c = conn ?: throw IllegalStateException("Too many redirects")
        try {
            val total = c.contentLength.toLong()
            var done = 0L
            var last = -1
            c.inputStream.use { input ->
                dest.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        done += n
                        if (total > 0) {
                            val pct = (done * 100 / total).toInt()
                            if (pct != last) { last = pct; progress(pct) }
                        }
                    }
                }
            }
            if (total > 0 && done != total) throw IllegalStateException("The download was cut short")
        } finally { c.disconnect() }
    }

    private fun openInstaller(apk: File, emit: (String, JSONObject) -> Unit) {
        report = emit
        // Android 8+: the app needs "Install unknown apps" permission once.
        if (Build.VERSION.SDK_INT >= 26 && !act.packageManager.canRequestPackageInstalls()) {
            pendingApk = apk
            askedAt = System.currentTimeMillis()
            emit("update", JSONObject().put("state", "permission"))
            val opened = tryStart(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${act.packageName}")))
                || tryStart(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES))
                || tryStart(Intent(Settings.ACTION_SECURITY_SETTINGS))
            if (!opened) emit("update", JSONObject().put("state", "permission-manual"))
            return
        }
        // Fire TV: use the classic install screen first (what Downloader and "Send files to TV" use).
        if (isFireTv()) {
            openSystemInstaller(apk, emit)
            if (installScreenAt > 0) return
            log(emit, "Trying Android’s package installer instead")
        }
        try {
            installWithSession(apk)
            log(emit, "Handed to Android’s installer")
        } catch (e: Exception) {
            log(emit, "Android’s installer refused (${e.message}); trying the install screen")
            // Older installers: hand the file to the system's package installer screen.
            val uri = if (Build.VERSION.SDK_INT >= 24) FileProvider.getUriForFile(act, "${act.packageName}.files", apk) else Uri.fromFile(apk)
            @Suppress("DEPRECATION")
            val ok = tryStart(Intent(Intent.ACTION_INSTALL_PACKAGE).setData(uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                .putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true))
                || tryStart(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
            if (!ok) emit("update", JSONObject().put("state", "error").put("msg", e.message ?: "The installer couldn’t be opened"))
        }
    }

    /** Streams the APK into a PackageInstaller session; Android shows one "Install" confirmation. */
    private fun installWithSession(apk: File) {
        val installer = act.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(act.packageName)
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            apk.inputStream().use { input ->
                session.openWrite("lumen-tv", 0, apk.length()).use { out ->
                    input.copyTo(out, 64 * 1024)
                    session.fsync(out)
                }
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            val pending = PendingIntent.getBroadcast(act, id, Intent(act, InstallReceiver::class.java).setPackage(act.packageName), flags)
            session.commit(pending.intentSender)
        }
    }

    /** The system "Install / Cancel" screen for the downloaded file. */
    private fun openSystemInstaller(apk: File, emit: (String, JSONObject) -> Unit) {
        val uri = if (Build.VERSION.SDK_INT >= 24) FileProvider.getUriForFile(act, "${act.packageName}.files", apk) else Uri.fromFile(apk)
        @Suppress("DEPRECATION")
        val ok = tryStart(Intent(Intent.ACTION_INSTALL_PACKAGE).setData(uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            .putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true).putExtra(Intent.EXTRA_RETURN_RESULT, false))
            || tryStart(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
        log(emit, if (ok) "Opened the install screen" else "The install screen couldn’t be opened")
        installScreenAt = if (ok) System.currentTimeMillis() else 0L
    }
    private var installScreenAt = 0L

    private fun isFireTv() = act.packageManager.hasSystemFeature("amazon.hardware.fire_tv") || Build.MODEL.startsWith("AFT")

    private fun tryStart(i: Intent): Boolean = try {
        act.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); true
    } catch (e: Exception) { false }

    // After the person allows "Install unknown apps", returning to the app continues the install.
    private var pendingApk: File? = null
    private var askedAt = 0L
    fun onResume(emit: (String, JSONObject) -> Unit) {
        if (confirmAt > 0 && System.currentTimeMillis() - confirmAt < 4000) {
            confirmAt = 0
            log(emit, "The confirm screen closed straight away")
            emit("update", JSONObject().put("state", "error").put("msg", "The TV closed the confirm screen. Try the other options below."))
        }
        if (installScreenAt > 0 && System.currentTimeMillis() - installScreenAt < 4000) {
            installScreenAt = 0
            log(emit, "The install screen closed straight away")
            emit("update", JSONObject().put("state", "error").put("msg", "The TV closed the install screen straight away. Check Install unknown apps is on for Lumen TV, or use the Downloader option below."))
        }
        val apk = pendingApk ?: return
        if (Build.VERSION.SDK_INT >= 26 && !act.packageManager.canRequestPackageInstalls()) {
            // Some Fire TVs open and immediately close that settings page: show the manual steps instead.
            if (System.currentTimeMillis() - askedAt < 4000) emit("update", JSONObject().put("state", "permission-manual"))
            return
        }
        pendingApk = null
        emit("update", JSONObject().put("state", "installing"))
        openInstaller(apk, emit)
    }

    companion object {
        const val DOWNLOADER = "com.esaba.downloader"
        /** Where install results go (set while an update is running). */
        @Volatile var report: ((String, JSONObject) -> Unit)? = null
        @Volatile var confirmAt = 0L
    }
}

/** Install results from PackageInstaller: shows Android's confirmation, or reports why it failed. */
class InstallReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, -999)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
                Updater.report?.invoke("update", JSONObject().put("state", "log").put("text", "Asking you to confirm the install"))
                Updater.confirmAt = System.currentTimeMillis()
                try { ctx.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (e: Exception) {
                    Updater.report?.invoke("update", JSONObject().put("state", "error").put("msg", "Android’s installer couldn’t be opened"))
                }
            }
            PackageInstaller.STATUS_SUCCESS -> { /* the app restarts on the new version (see RelaunchReceiver) */ }
            PackageInstaller.STATUS_FAILURE_ABORTED -> Updater.report?.invoke("update", JSONObject().put("state", "error").put("msg", "Update cancelled"))
            PackageInstaller.STATUS_FAILURE_CONFLICT, PackageInstaller.STATUS_FAILURE_INCOMPATIBLE ->
                Updater.report?.invoke("update", JSONObject().put("state", "error")
                    .put("msg", "This build can’t replace the installed app. Uninstall Lumen TV once and install the latest build; updates work after that."))
            PackageInstaller.STATUS_FAILURE_STORAGE -> Updater.report?.invoke("update", JSONObject().put("state", "error").put("msg", "Not enough free space on the TV"))
            else -> Updater.report?.invoke("update", JSONObject().put("state", "error")
                .put("msg", intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "The update didn’t install"))
        }
    }
}

/** After an update installs, open the app again on the new version. */
class RelaunchReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        try {
            ctx.startActivity(Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) { }
    }
}
