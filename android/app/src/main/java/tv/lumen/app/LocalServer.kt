package tv.lumen.app

import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.InputStream
import java.io.File
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import kotlin.concurrent.thread

/**
 * Tiny web page served on the home network so a phone can type and dictate searches,
 * and paste playlist logins, subtitle keys and wallpaper links into the TV.
 * Every form carries a 4-digit code shown on the TV, so other devices on the network can't send.
 */
class LocalServer(prefs: android.content.SharedPreferences, private val onMessage: (JSONObject) -> Unit) {
    val port = 8899
    // The same code for good, so a phone paired once keeps working after the app or TV restarts.
    val pin: String = prefs.getString("pin", null) ?: (1000..9999).random().toString().also { prefs.edit().putString("pin", it).apply() }
    @Volatile private var server: ServerSocket? = null

    private val subtitleFiles = ConcurrentHashMap<String, Pair<File, Long>>()
    val subtitleReads = AtomicInteger()
    private val random = SecureRandom()

    /** VLC can load HTTP subtitle paths even when it cannot open an app-private content URI. */
    fun publishSubtitle(file: File): String {
        require(server != null) { "Local subtitle server is unavailable" }
        require(file.isFile && file.length() in 20..5_000_000 && file.extension.equals("srt", true))
        val token = ByteArray(20).also(random::nextBytes).joinToString("") { "%02x".format(it.toInt() and 255) }
        for ((key, value) in subtitleFiles) if (value.second < System.currentTimeMillis()) subtitleFiles.remove(key, value)
        subtitleFiles[token] = file to (System.currentTimeMillis() + 3 * 60 * 60 * 1000L)
        return "http://127.0.0.1:$port/subtitles/$token.srt"
    }

    fun start() {
        if (server != null) return
        thread(name = "lumen-remote", isDaemon = true) {
            try {
                val s = ServerSocket(port)
                server = s
                while (!s.isClosed) {
                    val client = try { s.accept() } catch (e: Exception) { break }
                    thread(isDaemon = true) { try { handle(client) } catch (e: Exception) { } }
                }
            } catch (e: Exception) {
                server = null
            }
        }
    }

    fun stop() { try { server?.close() } catch (e: Exception) { } ; server = null }

    fun url(): String? {
        val ip = localIp() ?: return null
        return "http://$ip:$port"
    }

    private fun localIp(): String? = try {
        NetworkInterface.getNetworkInterfaces().toList()
            .filter { it.isUp && !it.isLoopback }
            .flatMap { it.inetAddresses.toList() }
            .firstOrNull { it is Inet4Address && it.isSiteLocalAddress }?.hostAddress
    } catch (e: Exception) { null }

    private fun handle(sock: Socket) {
        sock.use { c ->
            c.soTimeout = 10000
            val input = BufferedInputStream(c.getInputStream())
            val requestLine = readLine(input) ?: return
            var length = 0
            while (true) {
                val h = readLine(input) ?: break
                if (h.isEmpty()) break
                if (h.startsWith("Content-Length:", true)) length = h.substringAfter(':').trim().toIntOrNull() ?: 0
            }
            val parts = requestLine.split(" ")
            val method = parts.getOrNull(0) ?: "GET"
            val path = parts.getOrNull(1).orEmpty().substringBefore('?')
            if (path.startsWith("/subtitles/")) {
                val token = Regex("^/subtitles/([0-9a-f]{40})\\.srt$").matchEntire(path)?.groupValues?.get(1)
                val entry = token?.let(subtitleFiles::get)
                val file = entry?.let { pair -> pair.first.takeIf { pair.second > System.currentTimeMillis() && it.isFile && it.length() in 20..5_000_000 } }
                val valid = c.inetAddress.isLoopbackAddress && method in listOf("GET", "HEAD") && file != null
                val out = c.getOutputStream()
                if (valid) {
                    val bytes = file!!.readBytes()
                    out.write("HTTP/1.1 200 OK\r\nContent-Type: application/x-subrip; charset=utf-8\r\nContent-Length: ${bytes.size}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n".toByteArray())
                    if (method == "GET") { subtitleReads.incrementAndGet(); android.util.Log.i("LumenSubtitle", "served SRT to VLC"); out.write(bytes) }
                } else out.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                out.flush()
                return
            }
            val query = parts.getOrNull(1).orEmpty().substringAfter('?', "")
            val qp = parseForm(query)
            // The phone's voice page: a big search box for the phone keyboard's microphone.
            if (path == "/voice" && method == "GET") {
                if (qp["pin"] == pin) onMessage(JSONObject().put("type", "hello"))
                send(c, "text/html; charset=utf-8", voicePage(if (qp["pin"] == pin) pin else ""))
                return
            }
            // Sent from the voice page without leaving it: answers with a short text.
            if (path == "/send" && method == "POST" && length in 1..65536) {
                val buf = ByteArray(length)
                var n = 0
                while (n < length) { val r = input.read(buf, n, length - n); if (r < 0) break; n += r }
                send(c, "text/plain; charset=utf-8", submit(parseForm(String(buf, 0, n, Charsets.UTF_8))))
                return
            }
            var msg = ""
            if (method == "POST" && length in 1..65536) {
                val buf = ByteArray(length)
                var n = 0
                while (n < length) { val r = input.read(buf, n, length - n); if (r < 0) break; n += r }
                msg = submit(parseForm(String(buf, 0, n, Charsets.UTF_8)))
            }
            val body = page(msg).toByteArray(Charsets.UTF_8)
            val out = c.getOutputStream()
            out.write("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${body.size}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n".toByteArray())
            out.write(body)
            out.flush()
        }
    }

    private fun send(c: Socket, type: String, text: String) {
        val body = text.toByteArray(Charsets.UTF_8)
        val out = c.getOutputStream()
        out.write("HTTP/1.1 200 OK\r\nContent-Type: $type\r\nContent-Length: ${body.size}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n".toByteArray())
        out.write(body); out.flush()
    }

    /** Voice search from the phone: tap the microphone on the phone keyboard, speak, and Lumen searches on the TV. */
    private fun voicePage(knownPin: String): String = """<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><title>Lumen voice search</title>
<meta name="theme-color" content="#12161b"><meta name="apple-mobile-web-app-capable" content="yes">
<style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;font:17px/1.4 system-ui,sans-serif;background:#12161b;color:#ece7dd}
main{max-width:560px;margin:0 auto;padding:22px 16px 40px}h1{font-size:22px;margin:4px 0 2px}p{color:#b9b5ad;margin:4px 0 14px}
form{display:flex;gap:8px}input{flex:1;min-width:0;font:inherit;font-size:20px;color:inherit;background:#1c232a;border:2px solid #cfa968;border-radius:16px;padding:16px}
button{font:inherit;font-weight:700;border:0;border-radius:16px;padding:0 20px;background:#cfa968;color:#1d160a}
.msg{min-height:26px;margin:14px 2px;color:#cfa968;font-weight:600}.chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
.chips button{background:#252d36;color:#ece7dd;font-weight:500;padding:10px 14px;border-radius:20px}
.pin{display:none;margin:12px 0}.pin input{border-color:#2f3843;font-size:18px}a{color:#b9b5ad}
.big{font-size:44px;text-align:center;margin:10px 0 0}
</style></head><body><main>
<h1>Search Lumen TV</h1><p>Tap the <b>&#127908; microphone on your keyboard</b> and say a film, show or channel. The search opens on the TV.</p>
<form id="f"><input id="q" type="search" enterkeyhint="search" placeholder="Film, show or channel" autocomplete="off" autofocus><button>Search</button></form>
<div class="pin" id="pinbox"><p>Enter the code shown on the TV (only once):</p><input id="pin" inputmode="numeric" maxlength="4"></div>
<div class="msg" id="msg"></div>
<div class="chips" id="recent"></div>
<p style="margin-top:28px">Keep this page open, or add it to your home screen, for next time. <a href="/">More: add playlists, keys&hellip;</a></p>
</main><script>
var known="$knownPin",pin="";try{pin=known||localStorage.getItem('lpin')||'';if(known)localStorage.setItem('lpin',known)}catch(e){}
var q=document.getElementById('q'),msg=document.getElementById('msg'),pb=document.getElementById('pinbox'),pi=document.getElementById('pin');
if(!pin)pb.style.display='block';
function recent(){var r=[];try{r=JSON.parse(localStorage.getItem('lrecent')||'[]')}catch(e){}return r}
function paint(){var box=document.getElementById('recent');box.innerHTML='';recent().forEach(function(t){var b=document.createElement('button');b.type='button';b.textContent=t;b.onclick=function(){go(t)};box.appendChild(b)})}
function go(t){t=(t||'').trim();if(!t)return;var p=pin||pi.value.trim();if(!p){pb.style.display='block';pi.focus();msg.textContent='Enter the code from the TV first.';return}
msg.textContent='Sending\u2026';var x=new XMLHttpRequest();x.open('POST','/send');x.setRequestHeader('Content-Type','application/x-www-form-urlencoded');
x.onload=function(){var ok=/^Searching/.test(x.responseText);msg.textContent=ok?'\u2713 Searching for \u201c'+t+'\u201d on the TV':x.responseText;
if(ok){pin=p;try{localStorage.setItem('lpin',p);var r=recent().filter(function(z){return z!==t});r.unshift(t);localStorage.setItem('lrecent',JSON.stringify(r.slice(0,8)))}catch(e){}pb.style.display='none';q.value='';paint()}else if(/code/.test(x.responseText)){pin='';pb.style.display='block'}};
x.onerror=function(){msg.textContent='Can\u2019t reach the TV. Is Lumen open and the phone on the same Wi-Fi?'};
x.send('pin='+encodeURIComponent(p)+'&type=search&text='+encodeURIComponent(t))}
document.getElementById('f').onsubmit=function(e){e.preventDefault();go(q.value);q.blur();setTimeout(function(){q.focus()},300)};
paint();
</script></body></html>"""

    private fun readLine(s: InputStream): String? {
        val sb = StringBuilder()
        while (true) {
            val b = s.read()
            if (b < 0) return if (sb.isEmpty()) null else sb.toString()
            if (b == '\n'.code) return sb.toString().trimEnd('\r')
            if (sb.length > 8192) return null
            sb.append(b.toChar())
        }
    }

    private fun parseForm(body: String): Map<String, String> = body.split("&").mapNotNull {
        val i = it.indexOf('=')
        if (i <= 0) null else try {
            URLDecoder.decode(it.substring(0, i), "UTF-8") to URLDecoder.decode(it.substring(i + 1), "UTF-8")
        } catch (e: IllegalArgumentException) { null }
    }.toMap()

    private fun submit(f: Map<String, String>): String {
        if (f["pin"]?.trim() != pin) return "That code doesn’t match the one on the TV."
        val type = f["type"] ?: return ""
        val msg = JSONObject().put("type", type)
        when (type) {
            "search", "play", "oskey", "wallpaper" -> {
                val t = f["text"]?.trim().orEmpty()
                if (t.isEmpty()) return "Type something first."
                msg.put("text", t)
            }
            "xtream" -> {
                if (f["server"].isNullOrBlank() || f["user"].isNullOrBlank()) return "Fill in the server and username."
                msg.put("type", "playlist").put("playlist", JSONObject().put("type", "xtream").put("name", f["name"]?.ifBlank { null } ?: "My TV")
                    .put("server", f["server"]!!.trim()).put("user", f["user"]!!.trim()).put("pass", f["pass"]?.trim().orEmpty()))
            }
            "m3u" -> {
                if (f["url"].isNullOrBlank()) return "Paste the playlist link."
                msg.put("type", "playlist").put("playlist", JSONObject().put("type", "m3u").put("name", f["name"]?.ifBlank { null } ?: "My playlist")
                    .put("url", f["url"]!!.trim()).put("epgUrl", f["epg"]?.trim().orEmpty()))
            }
            else -> return ""
        }
        onMessage(msg)
        return when (type) {
            "search" -> "Searching on the TV."
            "play" -> "Playing on the TV."
            "oskey" -> "Subtitle key saved on the TV."
            "wallpaper" -> "Wallpaper changed on the TV."
            else -> "Sent. The TV is loading your playlist."
        }
    }

    private fun page(msg: String): String = """<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Lumen TV remote</title>
<style>
:root{color-scheme:dark}body{margin:0;font:16px/1.4 system-ui,sans-serif;background:#12161b;color:#ece7dd}
main{max-width:520px;margin:0 auto;padding:20px 16px 60px}h1{font-size:24px;margin:8px 0 4px}h2{font-size:17px;margin:28px 0 10px;color:#cfa968}
p{color:#b9b5ad;margin:4px 0 12px}form{background:#1c232a;border-radius:14px;padding:14px;margin:0 0 12px}
input{box-sizing:border-box;width:100%;font:inherit;color:inherit;background:#12161b;border:1px solid #2f3843;border-radius:10px;padding:12px;margin:4px 0 10px}
button{font:inherit;font-weight:600;border:0;border-radius:24px;padding:11px 20px;background:#cfa968;color:#1d160a;margin-right:8px}
button.alt{background:#252d36;color:#ece7dd}.msg{background:#252d36;border-left:4px solid #cfa968;padding:10px 12px;border-radius:8px;margin:12px 0}
label{font-size:14px;color:#b9b5ad}
</style></head><body><main>
<h1>Lumen TV remote</h1><p>Enter the code shown on the TV once; your browser remembers it.</p>
${if (msg.isNotEmpty()) "<div class=\"msg\">${esc(msg)}</div>" else ""}
<form method="post"><label>Code on the TV</label><input name="pin" id="pin" inputmode="numeric" maxlength="4" required>
<h2 style="margin-top:6px">Search the TV</h2><p>Type, or tap the microphone on your keyboard and speak.</p>
<input name="text" placeholder="Channel, film or show" autocomplete="off">
<button name="type" value="search">Search</button><button class="alt" name="type" value="play">Play channel</button></form>
<h2>Add Xtream Codes login</h2>
<form method="post"><input type="hidden" name="pin" class="pinc"><input name="name" placeholder="Name (optional)"><input name="server" placeholder="Server, e.g. http://example.com:8080">
<input name="user" placeholder="Username" autocapitalize="off"><input name="pass" placeholder="Password" autocapitalize="off">
<button name="type" value="xtream">Send to TV</button></form>
<h2>Add M3U playlist link</h2>
<form method="post"><input type="hidden" name="pin" class="pinc"><input name="name" placeholder="Name (optional)"><input name="url" placeholder="Playlist link"><input name="epg" placeholder="Guide (XMLTV) link, optional">
<button name="type" value="m3u">Send to TV</button></form>
<h2>OpenSubtitles API key</h2>
<form method="post"><input type="hidden" name="pin" class="pinc"><input name="text" placeholder="Paste your API key" autocapitalize="off"><button name="type" value="oskey">Save on TV</button></form>
<h2>Wallpaper</h2>
<form method="post"><input type="hidden" name="pin" class="pinc"><input name="text" placeholder="Link to a JPG or PNG"><button name="type" value="wallpaper">Set wallpaper</button></form>
</main><script>
var p=document.getElementById('pin');try{p.value=localStorage.getItem('lpin')||''}catch(e){}
document.querySelectorAll('form').forEach(function(f){f.addEventListener('submit',function(){try{localStorage.setItem('lpin',p.value)}catch(e){}
f.querySelectorAll('.pinc').forEach(function(h){h.value=p.value})})});
</script></body></html>"""

    private fun esc(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
}
