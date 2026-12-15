"""Exercise video review and offline reopening in a real browser."""
import http.server
import pathlib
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
        browser = playwright.chromium.launch(args=[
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

        with page.expect_file_chooser() as chooser:
            page.locator("#open-camera").click()
        assert chooser.value.element.get_attribute("capture") == "environment"
        chooser.value.set_files(str(clip))
        page.locator("#save-recording").wait_for(state="visible")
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
