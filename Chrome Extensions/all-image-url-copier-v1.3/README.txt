All Image URL Copier v1.3

MAIN FIX
- Copies ONLY a verified direct image address.
- It no longer treats normal webpage links as image URLs.
- Example rejected: https://en.wikipedia.org/wiki/File:IN-TG.svg
- Wikimedia File: pages are converted to the actual raw media file through Special:Redirect/file and then verified.
- Google encrypted-tbn*.gstatic.com thumbnails are never copied as the original.

HOW THE PERMANENT CHECK WORKS
1. The extension collects image-specific candidates from img/src/srcset/data-* metadata.
2. It does not blindly copy the surrounding link.
3. The background service worker requests the candidate and checks the HTTP Content-Type.
4. Only image/* responses (or a verified image-file endpoint fallback) are copied.
5. text/html pages such as Wikipedia File pages, article pages, result pages, etc. are rejected.

GOOGLE IMAGES
- Searches result-card image metadata and Google image URL parameters.
- Rejects encrypted-tbn/gstatic thumbnail proxy URLs.
- Supports Wikimedia File result links by resolving them to raw media.
- If Google does not expose a usable original image address, nothing bad is copied. You get a message instead.

CHATGPT / DYNAMIC SITES
- Supports normal <img>, <picture>, srcset, data-src, data-image-url, data-original, data-full-src, and nearby image metadata.
- Includes extra candidate collection for chatgpt.com and chat.openai.com image/search cards.
- Dynamic images loaded while scrolling are detected automatically.
- A candidate must still resolve as an actual image response before it is copied.

UI
- Toolbar icon OFF = normal/off icon.
- Toolbar icon ON = yellow icon + ON badge.
- Toggle applies immediately without page refresh.
- Yellow button on each image.
- After successful copy, button becomes a tick mark.

INSTALL / UPDATE
1. Extract this ZIP.
2. Open chrome://extensions
3. Turn Developer mode ON.
4. Remove the old All Image URL Copier, or replace the old folder and press Reload.
5. Click Load unpacked and select the extracted all-image-url-copier-v1.3 folder.
6. Pin the extension.

NOTE
Chrome blocks extensions on protected pages such as chrome:// pages and the Chrome Web Store.
Some websites intentionally hide the original image URL or require signed/authenticated requests. In that case this extension refuses to copy a webpage/thumbnail URL as a fake original.
