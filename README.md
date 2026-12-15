# Apex Video Review

A native iPad app for reviewing swimming footage. iPadOS 17 and later.

## Run on an iPad

1. On a Mac with Xcode 16 or later, open `ApexVideoReview.xcodeproj`.
2. Under the app target’s **Signing & Capabilities**, select your signing team. If needed, change the bundle identifier to one available to your team.
3. Select your connected iPad and Run. Use a physical iPad for recording and performance checks.

## Poolside review

- Import from Photos or Files, or record with the rear camera. The camera offers 4K/60 and 1080p/120 when the device exposes those formats. In-app recording is silent. Use the share button to save the original recording to Files or Photos before switching clips.
- Play at 100%, 50%, 40%, 30%, 20% or 10%. Drag the main timeline to move across the clip. Drag **Fine scrub** left or right for smaller changes, then use the frame buttons to find the event.
- For a turn measurement, pause at wall contact, press **Start**, scrub forward to the 10 m frame, then press **Stop**. **Reset** clears the stopwatch. Pausing the video pauses the clock. It follows the video’s media time at every speed. The display shows hundredths, while measurement precision depends on the source frames.
- Tap the pencil or select a line colour or width to draw over the video. Drawings apply to the current review and are cleared when a different clip is loaded. The Apex watermark is a semitransparent overlay inside the video frame.
- Files imports copy the source without re-encoding. Photos imports request the current representation. Photos-edited clips may already contain retimed sections. 6K/120 decoding depends on the source file and the iPad. The app has no automatic proxy conversion.

## First device check

Record and review one clip in each camera mode. Import a known 120 fps MOV, step six frames between stopwatch markers and check for about 0.05 seconds. Repeat at 50% and 10%. Scrub in both directions and check that drawing and the watermark sit inside landscape and portrait footage.
