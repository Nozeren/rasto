# Privacy check before a video is shared

Rasto blurs fields it recognises in tab recordings (passwords, card and ID fields, anything the page marks) and masks
secrets in the step log and `.har`, but that is best effort, and a window or screen recording blurs nothing. Look
before you say a video is safe.

## Sample the video

1. `rasto_frames` with the `video` (or `recording`) and `at`: a time every 2 seconds over the whole video, in
   batches of 60 or so (`every` stops at 60 frames, too few for a long video at 2 s). Add every step's time from `rasto_evidence`, every
   moment something is typed, and 1-second spacing around anything suspicious.
2. Read every frame. Use a width that lets you read small text (the default 960; go up to 1600 around forms and
   address bars).

## What to look for

- **Secrets:** passwords or PINs in clear text (a "show password" toggle, a field Rasto didn't recognise), API keys
  and tokens (in settings pages, URLs, `Authorization` headers in a dev tools panel, `.env` files in an editor),
  one-time codes, session ids in the address bar.
- **Personal data:** real names, emails, phone numbers, addresses, card numbers, ID numbers, customer records,
  avatars of real people. Test data like `sam@example.test` is fine.
- **Things around the app** (window and screen recordings): notifications, chat previews, other windows, browser
  tabs and bookmarks, the desktop, a terminal.
- **The step label and notes**: typed values shown on the label, and notes that quote data.
- **The address bar**: query strings with emails, tokens or internal hostnames the user may not want public.

## Report

For each finding: the time (`mm:ss`), what is visible, and how bad it is (secret, personal data, internal detail).
Say clearly which kind of check you did (every 2 s; text read at 960 px), since sampling can miss a single frame.

If you find nothing: "No secrets or personal data found in frames every 2 s and at every step"; don't call it
guaranteed safe. If you find something: the user can re-record with test data, cut that part, or blur it in an editor.
Rasto doesn't edit recorded videos. Never copy a found secret into your answer; describe where it is.

Also mention the other files: the `.har` and step log are redacted but hold URLs and request bodies; the HTML report
embeds both. Check them too if they will be shared.
