# Apex Video Review

Swimming video review for iPad. The web app installs from Safari to the Home Screen and saves its app files for offline use.

## Publish and install

In this repository’s Settings → Pages, choose **Deploy from a branch**, **main**, and **/(root)**, then Save.

After the Pages deployment succeeds, open https://johnweaver22.github.io/video-review/ in iPad Safari. Choose Share → Add to Home Screen → Open as Web App → Add. Open the installed app online once and wait for **Offline ready**. Test it in Airplane Mode before poolside use.

## Review controls

- Import a local video from Photos or Files, or record with the camera. Imported clips use their original file without re-encoding or downsampling.
- Playback speeds are 100%, 50%, 40%, 30%, 20% and 10%.
- The stopwatch follows video time and displays hundredths. Pause at wall contact, press Start, scrub to 10 m and press Stop. Reset clears it.
- Drag the main timeline to move through a clip. Drag Fine scrub for smaller changes. The arrow buttons use source presentation timestamps when available.
- Draw with a finger or Apple Pencil. Choose red, dark blue or yellow, and one of three widths. Undo and Clear remove drawings.
- The supplied Apex Swimming logo appears inside the video frame as a semitransparent watermark.

## Offline use and video quality

The app and all its code, icons and drawing tools are cached locally. There are no external fonts or CDN dependencies. Videos are processed on the device. Download cloud-only videos into Photos or Files before going offline.

Source timing is read from supported MP4/MOV sample tables, including composition offsets and edit lists. Other formats, fragmented recordings and oversized timing tables offer a source frame rate selector for approximate steps. Browser seeking and codec behaviour can affect which frame is displayed. Hundredths on the clock do not add source-frame precision.

4K/60 and 1080p/120 imports depend on the iPad’s decoder and the file codec. 6K/120 is best effort. Record video opens a rear-camera preview with 4K or 1080p and 30, 60 or 120 fps selectors. Allow camera and microphone access. The preview shows the camera name and reported format. A different or unconfirmed format requires explicit confirmation before recording. Available combinations depend on what iPadOS exposes to the web app.

An imported clip can be selected again when reopening the app. Drawings and timing marks last for the current review. Use Space to play or pause. Pinch the review to zoom and drag to pan. Use Save recording to keep a copy before leaving or switching clips. For longer or high bitrate footage, record in Camera and import the file.

## Verification

Run the timing and MP4 parsing checks with Node 22 or later.

```sh
node --test tests/review.test.mjs tests/offline.test.mjs
```

The GitHub Actions workflow also checks the offline release and exercises the review screen, source frame stepping, slow motion clock, drawing, rotation, camera and offline reopening in Chromium. The browser script needs Python, Playwright, Chromium and FFmpeg. Actual iPad Safari camera formats and playback performance require a device check.

After changing the web app, regenerate the checked offline asset hashes.

```sh
python3 scripts/build-offline.py
```

## Xcode project

The Swift iPad implementation is in `ApexVideoReview.xcodeproj` and `ApexVideoReview/`. It uses AVFoundation and needs Xcode on a Mac and an Apple signing team for installation.
