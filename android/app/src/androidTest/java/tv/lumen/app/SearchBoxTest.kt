package tv.lumen.app

import android.content.Intent
import android.os.ParcelFileDescriptor
import android.view.KeyEvent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The TV search box (where the Fire TV keyboard dictates while the mic button is held), driven the
 * way a person uses it: Search opens the box by itself, text typed there is searched in Lumen,
 * the mic path opens it again, Back on an empty box cancels, and it opens every time after that.
 */
@RunWith(AndroidJUnit4::class)
class SearchBoxTest {
    @Test fun searchBoxOpensEveryTimeAndItsTextIsSearchedInLumen() {
        val ins = InstrumentationRegistry.getInstrumentation(); val context = ins.targetContext
        val act = ins.startActivitySync(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)) as MainActivity
        val out = File(context.getExternalFilesDir(null), "vlc-tests").apply { mkdirs() }
        val log = StringBuilder()
        fun shell(c: String) = ParcelFileDescriptor.AutoCloseInputStream(ins.uiAutomation.executeShellCommand(c)).bufferedReader().use { it.readText() }
        fun js(e: String): String {
            val done = CountDownLatch(1); var a = "null"
            ins.runOnMainSync { act.webView.evaluateJavascript(e) { a = it; done.countDown() } }
            return if (done.await(5, TimeUnit.SECONDS)) a else "null"
        }
        fun waitFor(label: String, timeout: Long = 15000, cond: () -> Boolean) {
            val until = System.currentTimeMillis() + timeout
            while (System.currentTimeMillis() < until) { if (cond()) return; Thread.sleep(200) }
            File(out, "searchbox-failure-activities.txt").writeText(shell("dumpsys activity activities"))
            File(out, "searchbox-log.txt").writeText(log.toString())
            fail(label)
        }
        fun boxOnTop() = shell("dumpsys activity activities").lineSequence().any { (it.contains("mResumedActivity") || it.contains("topResumedActivity")) && it.contains("SearchActivity") }
        fun lumenOnTop() = shell("dumpsys activity activities").lineSequence().any { (it.contains("mResumedActivity") || it.contains("topResumedActivity")) && it.contains("tv.lumen.app/.MainActivity") }
        fun boxCount() = shell("dumpsys activity activities").lineSequence().count { it.trim().startsWith("* ActivityRecord") && it.contains("SearchActivity") } +
            shell("dumpsys activity activities").lineSequence().count { it.contains("Hist") && it.contains("SearchActivity") }
        fun keyboard() = shell("dumpsys input_method").lineSequence().firstOrNull { it.contains("mInputShown") || it.contains("isInputShown") || it.contains("mImeWindowVis") }?.trim() ?: "?"
        fun searched() = js("(()=>{const c=__app.current();return c&&c.name==='search'?(document.querySelector('#view input')||{}).value||'':'-'})()").trim('"')
        fun box(): SearchActivity? {
            var a: SearchActivity? = null
            ins.runOnMainSync { a = androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(androidx.test.runner.lifecycle.Stage.RESUMED).filterIsInstance<SearchActivity>().firstOrNull() }
            return a
        }
        fun boxText(): String { var t = "?"; val a = box() ?: return "(no box)"; ins.runOnMainSync { val f = SearchActivity::class.java.getDeclaredField("edit").apply { isAccessible = true }; t = (f.get(a) as android.widget.EditText).text.toString() }; return t }
        fun state() = "screen/query=${searched()} results=${js("JSON.stringify(window.__textResults||[])")} top=${shell("dumpsys activity activities").lineSequence().filter { it.contains("ResumedActivity") }.joinToString(" | ") { it.trim() }} focus=${shell("dumpsys window").lineSequence().firstOrNull { it.contains("mCurrentFocus") }?.trim()} keyboard=${keyboard()}"
        fun typeAndSearch(text: String) {
            waitFor("the search box did not open; ${state()}") { boxOnTop() }
            waitFor("the box's window never got the focus; ${state()}", 8000) { shell("dumpsys window").lineSequence().any { it.contains("mCurrentFocus") && it.contains("SearchActivity") } }
            Thread.sleep(800)   // the keyboard comes up
            log.append("box open; keyboard: ${keyboard()}; boxes: ${boxCount()}\n")
            ins.sendStringSync(text)
            waitFor("the typed text never reached the box (box has \"${boxText()}\"); ${state()}", 5000) { boxText() == text }
            ins.sendKeyDownUpSync(KeyEvent.KEYCODE_ENTER)
            waitFor("Lumen did not come back after Search in the box; ${state()}") { lumenOnTop() }
            waitFor("Lumen did not search for \"$text\"; ${state()}") { searched() == text }
            log.append("searched in Lumen: $text\n")
        }
        try {
            waitFor("Lumen did not load", 30000) { js("!!(window.__app&&window.Native)") == "true" }
            // 1. Opening Search brings up the box by itself, as before
            js("__app.go('search',{},{root:true});true")
            typeAndSearch("kerala")
            // 2. The mic / Search key path (Fire TV) opens the same box
            js("__app.askText('');true")
            typeAndSearch("news")
            // 3. Back on an empty box cancels and returns to Lumen
            js("__app.askText('');true")
            waitFor("the search box did not open the third time") { boxOnTop() }
            Thread.sleep(1000)
            repeat(2) { if (boxOnTop()) { ins.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK); Thread.sleep(700) } }   // first Back may only close the keyboard
            waitFor("Back did not close the empty box; ${state()}") { lumenOnTop() }
            log.append("after cancel: ${state()}\n")
            log.append("Back on an empty box: closed\n")
            // 4. ...and it still opens every time afterwards
            js("__app.askText('');true")
            typeAndSearch("cinema")
            File(out, "searchbox-verified.txt").writeText("Search box: opens by itself on Search, opens from the mic path, Back cancels, opens again: PASS\n$log")
        } finally {
            File(out, "searchbox-log.txt").writeText(log.toString())
            ins.runOnMainSync { act.finish() }
        }
    }
}
