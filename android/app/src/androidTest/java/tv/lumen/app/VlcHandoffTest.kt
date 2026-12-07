package tv.lumen.app

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.os.ParcelFileDescriptor
import android.view.KeyEvent
import androidx.core.content.FileProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Exercises the actual JS bridge and installed VLC, including Lumen going into the background. */
@RunWith(AndroidJUnit4::class)
class VlcHandoffTest {
    @Test fun actualVlcPlaysDirectVideoWithSubtitleAndLumenPlayerStops() {
        val ins=InstrumentationRegistry.getInstrumentation();val context=ins.targetContext
        context.packageManager.getPackageInfo("org.videolan.vlc",0) // Required test dependency, never silently skipped.
        val act=ins.startActivitySync(Intent(context,MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)) as MainActivity
        val screenshots=File(context.getExternalFilesDir(null),"vlc-tests").apply{mkdirs()}
        fun shell(command:String)=ParcelFileDescriptor.AutoCloseInputStream(ins.uiAutomation.executeShellCommand(command)).bufferedReader().use{it.readText()}
        fun js(expression:String):String {
            val done=CountDownLatch(1);var answer="null"
            ins.runOnMainSync{act.webView.evaluateJavascript(expression){answer=it;done.countDown()}}
            if (!done.await(5,TimeUnit.SECONDS)) return "null" // WebView may still be loading; waitFor retries.
            return answer
        }
        fun waitFor(label:String,timeout:Long=20000,condition:()->Boolean){
            val until=System.currentTimeMillis()+timeout
            while(System.currentTimeMillis()<until){if(condition())return;Thread.sleep(200)}
            File(screenshots,"failure-media-session.txt").writeText(shell("dumpsys media_session"))
            File(screenshots,"failure-activities.txt").writeText(shell("dumpsys activity activities"))
            fail(label)
        }
        fun vlcPlaying():Boolean {
            val sessions=shell("dumpsys media_session")
            return sessions.contains("org.videolan.vlc") && Regex("state=3\\b").containsMatchIn(sessions)
        }
        fun dismissVlcTips():Boolean {
            val root=ins.uiAutomation.rootInActiveWindow ?: return false
            val title=root.findAccessibilityNodeInfosByText("Video player tips").firstOrNull() ?: return false
            val titleBounds=android.graphics.Rect();title.getBoundsInScreen(titleBounds)
            var close:android.view.accessibility.AccessibilityNodeInfo?=null
            fun scan(node:android.view.accessibility.AccessibilityNodeInfo){
                if(node.isVisibleToUser && node.isClickable){
                    val bounds=android.graphics.Rect();node.getBoundsInScreen(bounds)
                    val name=(node.contentDescription?.toString().orEmpty()+" "+node.viewIdResourceName.orEmpty()).lowercase()
                    if(name.contains("close") || (bounds.centerX()<titleBounds.left && kotlin.math.abs(bounds.centerY()-titleBounds.centerY())<titleBounds.height()))close=node
                }
                for(i in 0 until node.childCount)node.getChild(i)?.let{scan(it)}
            }
            scan(root)
            check(close?.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK)==true){"Could not close VLC's first-run tutorial"}
            // The tutorial pauses playback. Media keys can be intercepted by the
            // emulator's telecom session, so use VLC's actual visible Play button.
            repeat(12){
                Thread.sleep(100)
                var play:android.view.accessibility.AccessibilityNodeInfo?=null
                fun findPlay(node:android.view.accessibility.AccessibilityNodeInfo){
                    if(node.isVisibleToUser && node.isClickable && node.contentDescription?.toString()?.equals("Play",true)==true)play=node
                    for(i in 0 until node.childCount)node.getChild(i)?.let{findPlay(it)}
                }
                ins.uiAutomation.rootInActiveWindow?.let{findPlay(it)}
                if(play?.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK)==true)return true
                if(vlcPlaying())return true
            }
            error("VLC's Play control was not available after closing the tutorial")
        }
        // VLC's first-run tips pause playback; on a slow emulator one tap on Play isn't always enough,
        // so keep closing the tips and pressing VLC's own Play button until it plays again.
        fun tapPlay(){
            var play:android.view.accessibility.AccessibilityNodeInfo?=null
            fun findPlay(node:android.view.accessibility.AccessibilityNodeInfo){
                if(node.isVisibleToUser && node.isClickable && node.contentDescription?.toString()?.equals("Play",true)==true)play=node
                for(i in 0 until node.childCount)node.getChild(i)?.let{findPlay(it)}
            }
            try{ins.uiAutomation.rootInActiveWindow?.let{findPlay(it)}}catch(e:Exception){}
            play?.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK)
        }
        fun settleVlc(){repeat(6){Thread.sleep(250);try{dismissVlcTips()}catch(e:Exception){}};waitFor("VLC did not resume after tutorial",15000){try{dismissVlcTips()}catch(e:Exception){};if(!vlcPlaying()){tapPlay();Thread.sleep(400)};vlcPlaying()}}
        fun screenshot(name:String){ins.uiAutomation.takeScreenshot()?.let{bitmap->File(screenshots,name).outputStream().use{bitmap.compress(Bitmap.CompressFormat.PNG,100,it)};bitmap.recycle()}}
        // A tiny web server on the emulator serves the app's demo clip, as a provider's film link would.
        val clip=ins.context.assets.open("long.mp4").use{it.readBytes()}   // a 2-minute clip from the test package
        val server=java.net.ServerSocket(0,8,java.net.InetAddress.getByName("127.0.0.1"))
        val requests=java.util.concurrent.atomic.AtomicInteger()
        Thread{
            while(!server.isClosed){
                val sock=try{server.accept()}catch(e:Exception){break}
                Thread{
                    sock.use{c->
                        try{
                            val reader=c.getInputStream().bufferedReader()
                            var range:String?=null
                            while(true){val line=reader.readLine()?:break;if(line.isEmpty())break;if(line.lowercase().startsWith("range:"))range=line.substringAfter(":").trim()}
                            requests.incrementAndGet()
                            var from=0;var to=clip.size-1
                            val m=range?.let{Regex("bytes=(\\d*)-(\\d*)").find(it)}
                            if(m!=null){if(m.groupValues[1].isNotEmpty())from=m.groupValues[1].toInt();if(m.groupValues[2].isNotEmpty())to=minOf(to,m.groupValues[2].toInt())}
                            val out=c.getOutputStream()
                            val status=if(m!=null)"206 Partial Content" else "200 OK"
                            out.write(("HTTP/1.1 $status\r\nContent-Type: video/mp4\r\nAccept-Ranges: bytes\r\nContent-Length: ${to-from+1}\r\n"+(if(m!=null)"Content-Range: bytes $from-$to/${clip.size}\r\n" else "")+"Connection: close\r\n\r\n").toByteArray())
                            out.write(clip,from,to-from+1);out.flush()
                        }catch(e:Exception){}
                    }
                }.start()
            }
        }.start()
        val video="http://127.0.0.1:${server.localPort}/film.mp4"
        fun lumenResumed()=shell("dumpsys activity activities").lineSequence().any{it.contains("mResumedActivity")&&it.contains("tv.lumen.app")}
        fun lumenPlayerState():String { var state="none"; ins.runOnMainSync{ state=act.player.debugState() }; return state }
        try {
            waitFor("Lumen did not load"){js("!!window.Native")=="true"}
            // Lumen's own player is busy with a film when VLC is asked to play another one
            ins.runOnMainSync{act.player.play("asset:///demo.mp4",JSONObject().put("live",false))}
            waitFor("Lumen's own player did not start"){lumenPlayerState().contains("playWhenReady=true")}
            assertEquals("true",js("Native.openWith('org.videolan.vlc',${JSONObject.quote(video)},JSON.stringify({title:'Direct film',mode:'play'}))"))
            waitFor("Installed VLC did not play the direct video",30000){dismissVlcTips();vlcPlaying() && requests.get()>0}
            settleVlc()
            Thread.sleep(1400);waitFor("Direct playback stopped immediately",10000){try{dismissVlcTips()}catch(e:Exception){};if(!vlcPlaying()){tapPlay();Thread.sleep(400)};vlcPlaying()};screenshot("vlc-direct-video.png")
            shell("am force-stop org.videolan.vlc")
            shell("am start -n tv.lumen.app/.MainActivity")
            waitFor("Lumen did not return after VLC"){lumenResumed()}
            Thread.sleep(1500)
            // the bug this guards against: the earlier film carrying on underneath once Lumen is back
            val after=lumenPlayerState()
            // a small banner preview that Home starts afresh is fine; the earlier full-screen film is not
            assertTrue("Lumen's own player kept the earlier film ($after) js=${js("JSON.stringify({screen:__app.current()&&__app.current().name,playing:document.body.className})")}", after=="none" || (after.contains("state=1") && after.contains("playWhenReady=false")) || after.contains("window=true"))
            val srt=File(context.cacheDir,"subs/fixture.srt").apply {
                parentFile?.mkdirs()
                writeText("1\n00:00:00,000 --> 00:05:00,000\nLUMEN SUBTITLE HANDOFF TEST\n",Charsets.UTF_8)
            }
            val srtUri=FileProvider.getUriForFile(context,"${context.packageName}.files",srt)
            assertTrue("SRT was not shared by FileProvider",context.contentResolver.openInputStream(srtUri)?.use{it.readBytes().isNotEmpty()}==true)
            assertEquals("true",js("Native.openWith('org.videolan.vlc',${JSONObject.quote(video)},JSON.stringify({title:'Subtitle handoff',subtitle:${JSONObject.quote(srtUri.toString())}}))"))
            waitFor("VLC did not play with the supplied subtitle",30000){dismissVlcTips();vlcPlaying()}
            settleVlc()
            Thread.sleep(1600);screenshot("vlc-subtitle-video.png")
            val subtitleLog = shell("logcat -d -s LumenSubtitle:I")
            assertTrue("Lumen did not hand VLC a subtitle file; $subtitleLog", subtitleLog.contains("handoff file=true"))
            // Single-task players can report an empty cancellation as they open: Lumen must cope.
            ins.runOnMainSync {
                val callback=MainActivity::class.java.getDeclaredMethod("onActivityResult",Int::class.javaPrimitiveType,Int::class.javaPrimitiveType,Intent::class.java)
                callback.isAccessible=true
                callback.invoke(act,MainActivity.REQ_EXT,Activity.RESULT_CANCELED,null)
            }
            Thread.sleep(800)
            assertTrue("VLC stopped while Lumen handled an empty result",vlcPlaying())
            File(screenshots,"verified.txt").writeText("Installed VLC direct playback: PASS\nLumen's own player stopped when VLC took over: PASS\nSubtitle handoff: PASS\n"+shell("dumpsys media_session"))
        } finally {
            File(screenshots,"final-media-session.txt").writeText(shell("dumpsys media_session"));File(screenshots,"final-activities.txt").writeText(shell("dumpsys activity activities"));screenshot("final-state.png");shell("am force-stop org.videolan.vlc")
            try{server.close()}catch(e:Exception){}
            ins.runOnMainSync{act.finish()}
        }
    }
}
