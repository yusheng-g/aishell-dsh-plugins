# QR rendering tool (`aishell-dsh-qr`)

Rendering short text — a URL, Wi-Fi credentials, a short code — as a scannable
QR code inside the conversation, without leaving the working directory.

## 1. Background and problem

Some content has to reach another device by scanning (a link to a phone, Wi-Fi
credentials such as `WIFI:T:WPA;S:...;P:...;;`, a one-time code). A model told
to "write a QR code" improvises the encoder: it runs a system binary that may
not be installed, hand-rolls a matrix, or pastes a base64 blob nothing can
verify. Each failure is silent — the reply renders, the image is simply
unscannable, and neither the model nor the reader finds out until the phone
refuses it.

**Design problem:** the capability must belong to the plugin, not to whatever
happens to be installed on the host, and the image must be a real file in the
conversation's working directory so the renderer, reader and reader's tools all
see the same artifact. The package has one host-only tool; it has no browser
half, no network access and no credential.

## 2. Tool contract

```
aishell__qr(text, relativePath, overwrite?)

  text          the exact bytes to encode — a URL, Wi-Fi credentials, a code
  relativePath  where to write it, relative to the working directory;
                required, because this is the string the reply references
  overwrite     replace an existing file; defaults to false
```

Returns `{ relativePath, absolutePath }` and tells the reply to show the image
with the encoded text beneath it: a code the reader cannot scan has no fallback
unless the same text is beside it. The text is not echoed back — it is the
argument the call was given, so the reply already holds it.

## 3. Design decisions

### 3.1 A file in the working directory

The conversation renders an image by path — `![alt](path.png)` — and strips
`data:` destinations. A file in the working directory is the shape that
displays, and it is also what lets the reader open, drag out or print the code.
The renderer resolves the destination against the session's working directory,
so the path the tool answers with is the path the reply writes. A relative
subdirectory works and is created on demand (`qr/recharge.png` displays as
`recharge.png` does).

### 3.2 Encoding in-process

- `qrcode-generator` builds the QR matrix.
- The PNG container is written here: `IHDR` / `IDAT` / `IEND` framed over
  `node:zlib`'s deflate and CRC-32.
- Defaults: `DEFAULT_SCALE = 8`, `DEFAULT_MARGIN = 4` (quiet zone).
- A QR symbol is two colours, so a PNG library would be a dependency carried by
  every install for a code path that runs only when someone asks to pay an
  invoice.
- Verified end to end with `zbarimg`: the image decodes back to the exact text,
  including a URL's `#` fragment, which is the part a shell round trip would
  drop.

### 3.3 Refusals

- **Existing path is not replaced unless `overwrite: true`.** A silent replace
  would leave every earlier reply referencing that path showing the new code in
  place of the one it described. The write uses `wx`, so the refusal is atomic
  and two concurrent calls cannot both pass a check.
- **A path outside the working directory is refused.** Absolute paths and `..`
  segments are refused and nothing is written; the rendered image and the trust
  boundary both stop at the working directory.
- **The path is required.** It is the string the reply references; a name the
  tool picked is one the model would not know.

## 4. Failure behaviour

| Case | Behaviour |
|---|---|
| `text` empty or too large for a QR version | typed tool error; no file written |
| `relativePath` absolute or containing `..` | refused; nothing written |
| target exists, `overwrite` false/absent | refused; existing file untouched |
| target exists, `overwrite` true | replaced atomically |
| write failure (permissions, missing directory) | directory is created on demand; failure is a typed error and no partial file remains |

## 5. Security and limits

- No network access. Nothing leaves the machine.
- No credentials, no cloud API.
- No browser half — nothing to render.
- No files outside the path the caller names within the working directory.
- One tool, one schema; the package mounts nothing else. It is a per-purpose
  tool package (a new general-purpose tool gets its own package), so `dsh plugin
  add` stays a list of things somebody asked for.

## 6. Testing

Tests in `packages/aishell-qr/tests` cover encode dimensions and quiet zone,
PNG structure (signature/IHDR/IDAT/IEND, CRC), overwrite refusal and replacement,
path validation (absolute and `..`), directory creation and returned paths.
