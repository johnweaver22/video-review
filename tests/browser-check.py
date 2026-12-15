"""Exercise video review and offline reopening in a real browser."""
import http.server
import pathlib
import os
import json
import subprocess
import tempfile
import threading
import functools
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parents[1]
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(root))
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
url = f"http://127.0.0.1:{server.server_port}/"

try:
    with tempfile.TemporaryDirectory() as scratch, sync_playwright() as playwright:
        clip = pathlib.Path(scratch) / "review-120.mp4"
        subprocess.run([
            "ffmpeg", "-v", "error", "-y", "-f", "lavfi",
            "-i", "testsrc2=size=640x360:rate=120", "-t", "4",
            "-c:v", "libx264", "-preset", "ultrafast", "-bf", "2",
            "-g", "60", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(clip)
        ], check=True)
        browser = playwright.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"), args=[
            "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"
        ])
        context = browser.new_context(viewport={"width": 1194, "height": 834}, has_touch=True)
        context.grant_permissions(["camera"])
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(url)
        page.wait_for_function("document.querySelector('#offline-status').textContent === 'Offline ready'")
        page.locator("#file-input").set_input_files(str(clip))
        page.wait_for_function("document.querySelector('#frame-message').textContent === 'Source frame timing loaded'")
        page.locator("#timer-toggle").click()
        for step in range(6):
            page.locator("#next-frame").click()
            page.wait_for_function("!document.querySelector('#next-frame').disabled")
            print("Frame", step + 1, page.locator("#review-video").evaluate("(v) => v.currentTime"),
                  page.locator("#elapsed").inner_text(), flush=True)
        page.locator("#timer-toggle").click()
        assert page.locator("#elapsed").inner_text() == "00:00.05", page.locator("#elapsed").inner_text()
        print("PASS six 120 fps source frames measure 0.05 seconds")

        page.locator("#timer-reset").click()
        page.locator('[data-speed="0.1"]').click()
        assert page.locator("#review-video").evaluate("(v) => v.playbackRate") == 0.1
        page.locator("#timer-toggle").click()
        page.keyboard.press("Space")
        page.wait_for_timeout(1200)
        page.keyboard.press("Space")
        elapsed = float(page.locator("#elapsed").inner_text().split(":")[1])
        assert 0.09 < elapsed < 0.25, elapsed
        print("PASS clock follows video time at 10 percent playback")

        page.locator("#draw-toggle").click()
        rect = page.locator("#drawing-canvas").bounding_box()
        page.mouse.move(rect["x"] + rect["width"] * .3, rect["y"] + rect["height"] * .4)
        page.mouse.down()
        page.mouse.move(rect["x"] + rect["width"] * .7, rect["y"] + rect["height"] * .6, steps=10)
        page.mouse.up()
        assert page.locator("#undo").is_enabled()
        assert page.locator(".watermark").is_visible()
        page.set_viewport_size({"width": 834, "height": 1194})
        page.wait_for_timeout(150)
        assert page.locator("#timer-toggle").is_visible()
        assert page.locator("#undo").is_visible()
        bounds = page.locator("#video-frame").bounding_box()
        stage = page.locator("#stage").bounding_box()
        assert bounds["width"] <= stage["width"] and bounds["height"] <= stage["height"]
        print("PASS drawing, watermark and iPad portrait layout")

        context.set_offline(True)
        page.reload()
        page.wait_for_function("document.querySelector('#offline-status').textContent === 'Offline ready'")
        page.locator("#file-input").set_input_files(str(clip))
        page.wait_for_function("document.querySelector('#frame-message').textContent === 'Source frame timing loaded'")
        assert not errors, errors
        print("PASS offline reload, video import and local frame indexing")

        # A deterministic camera source exercises the real browser encoder offline.
        page.evaluate("""() => {
          window.cameraRequests = [];
          navigator.mediaDevices.getUserMedia = async ({video}) => {
            window.cameraRequests.push(video);
            const w = video.width.exact, h = video.height.exact, fps = video.frameRate.ideal;
            const canvas = document.createElement('canvas');
            canvas.width = fps === 120 ? 640 : w;
            canvas.height = fps === 120 ? 360 : h;
            const ctx = canvas.getContext('2d');
            function paint() {
              ctx.fillStyle = Math.floor(performance.now()/40)%2 ? 'blue' : 'white';
              ctx.fillRect(0,0,64,64);
            }
            paint();
            const stream = canvas.captureStream(fps);
            const clock = setInterval(paint, 1000/fps);
            window.cameraTrack = stream.getVideoTracks()[0];
            cameraTrack.applyConstraints = async () => { throw new DOMException('unsupported', 'OverconstrainedError'); };
            const stop = cameraTrack.stop.bind(cameraTrack);
            cameraTrack.stop = () => { clearInterval(clock); stop(); };
            return stream;
          };
        }""")
        page.locator("#open-camera").click()
        page.wait_for_function("!document.querySelector('#record').disabled")
        assert '3840 × 2160' in page.locator("#camera-status").inner_text()
        assert page.evaluate("cameraRequests[0].frameRate.ideal") == 60
        assert page.evaluate("cameraRequests[0].facingMode.exact") == "environment"
        page.locator("#camera-fps").select_option("120")
        page.wait_for_function("document.querySelector('#camera-status').textContent.includes('Selected format unconfirmed')")
        assert "640 × 360" in page.locator("#camera-status").inner_text()
        assert page.locator("#camera-preview").evaluate("(v) => v.videoWidth") == 640
        page.once("dialog", lambda dialog: dialog.dismiss())
        page.locator("#record").click()
        assert page.locator("#record").inner_text() == "Record available format"
        assert page.evaluate("cameraTrack.readyState") == "live"
        page.locator("#camera-resolution").select_option("1920")
        page.locator("#camera-fps").select_option("30")
        page.wait_for_function("document.querySelector('#camera-status').textContent.includes('1920 × 1080')")
        page.locator("#camera-resolution").select_option("3840")
        page.locator("#camera-fps").select_option("60")
        page.wait_for_function("!document.querySelector('#record').disabled")
        page.locator("#record").click()
        page.wait_for_timeout(2400)
        page.locator("#record").click()
        page.locator("#save-recording").wait_for(state="visible", timeout=10000)
        assert page.evaluate("cameraTrack.readyState") == "ended"
        encoded = page.locator("#review-video").evaluate("""async v =>
          Array.from(new Uint8Array(await (await fetch(v.src)).arrayBuffer()))""")
        saved = pathlib.Path(scratch)/'recorded.mp4'
        saved.write_bytes(bytes(encoded))
        info = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(saved)]))["streams"][0]
        assert (info["width"],info["height"]) == (3840,2160), info
        print("PASS camera selectors, rejected downgrade, MP4 recording and offline review", flush=True)
        frame = page.locator("#video-frame").bounding_box()
        x = frame["x"] + frame["width"] / 2
        y = frame["y"] + frame["height"] / 2
        client = context.new_cdp_session(page)
        for action, gap in [("touchStart", 20), ("touchMove", 65), ("touchEnd", 0)]:
            points = [{"x": x-gap, "y": y, "id": 1}, {"x": x+gap, "y": y, "id": 2}] if gap else []
            client.send("Input.dispatchTouchEvent", {"type": action, "touchPoints": points})
        page.locator("#zoom-reset").click()
        assert page.locator("#zoom-reset").is_hidden()
        assert not errors, errors
        browser.close()
finally:
    server.shutdown()
