// "Send sticker" bookmarklet body. Runs in WhatsApp Web, opens the Audio Stickers
// send window, and when that window posts a sticker, sends it as a sound sticker
// through WhatsApp Web's own media functions. Those functions are internal and can
// change with a WhatsApp update. `APP` is defined by the wrapper the app builds.
// Send method adapted from github.com/Vishal-770/whatsapp-audio-stickers (lib/sender.js).
const TAG = 'audio-stickers';
if (location.origin !== 'https://web.whatsapp.com') {
  window.open(APP + '/send', TAG + '-send', 'width=440,height=720');
} else {
  const popup = window.open(APP + '/send', TAG + '-send', 'width=440,height=720');
  const lock = Symbol.for(TAG + '.listener');
  if (window[lock]) window[lock].abort();
  const controller = new AbortController();
  window[lock] = controller;
  addEventListener('message', async event => {
    if (event.origin !== APP || event.data?.type !== TAG + ':send') return;
    const reply = message => event.source?.postMessage({type: TAG + ':result', ...message}, APP);
    reply({status: 'sending'});
    reply(await sendSoundSticker(event.data));
  }, {signal: controller.signal});
  if (!popup) alert('Allow pop-ups for web.whatsapp.com, then click the bookmark again.');
}

async function sendSoundSticker(payload) {
  const failed = 'Sending failed. WhatsApp Web may have updated. Reload it and try again';
  const uncertain = 'WhatsApp did not confirm the send. Check the chat before trying again';
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const busy = Symbol.for(TAG + '.sending');
  if (window[busy]) return {error: 'A sticker is already being sent'};
  window[busy] = true;
  let started = false;
  let webpack;
  const restore = [];

  const lookup = name => {
    for (const loader of [window.importNamespace, window.require, webpack]) {
      if (typeof loader !== 'function') continue;
      try { const value = loader.call(window, name); if (value) return value; } catch {}
    }
    return null;
  };
  const useWebpack = () => {
    const chunks = window.webpackChunkwhatsapp_web_client;
    if (!webpack && Array.isArray(chunks) && chunks.push !== Array.prototype.push) {
      chunks.push([[TAG + '-' + crypto.randomUUID()], {}, loader => { webpack = loader; }]);
    }
  };
  const unwrap = module => module?.default ?? module;
  const override = (module, property, wrap) => {
    const original = module?.[property];
    if (typeof original !== 'function') return;
    const replacement = wrap(original);
    try {
      if (!Reflect.set(module, property, replacement) || module[property] !== replacement) return;
      restore.push(() => { if (module[property] === replacement) Reflect.set(module, property, original); });
    } catch {}
  };
  // Sound stickers are behind rollout flags in some accounts. Enable them for this send only.
  const enableSoundStickers = () => {
    const flags = new Set(['sound_stickers_creation_enabled', 'sound_stickers_consumption_enabled',
      'sound_stickers_audio_playing_enabled']);
    override(lookup('WAWebABProps'), 'getABPropConfigValue', original => function (name, ...rest) {
      return flags.has(name) ? true : original.call(this, name, ...rest);
    });
    const gating = lookup('WAWebSoundStickerGating');
    for (const property of ['isSoundStickerCreationEnabled', 'isSoundStickerConsumptionEnabled',
      'isSoundStickerPlaybackEnabled']) override(gating, property, () => () => true);
  };

  const bytes = value => new Uint8Array(value);
  const base64 = value => {
    if (typeof value === 'string') return value;
    const data = bytes(value);
    let binary = '';
    for (let i = 0; i < data.length; i += 16384) binary += String.fromCharCode(...data.subarray(i, i + 16384));
    return btoa(binary);
  };
  const sha256 = async data => base64(await crypto.subtle.digest('SHA-256', data));
  const loggedOut = () => Boolean(document.querySelector('[data-ref] canvas, [data-testid="qrcode"]'));

  // Streaming sidecar: a 10-byte HMAC per 64 KB block of the encrypted audio.
  async function sidecar(ogg, mediaKey, encryptedHash) {
    const subtle = crypto.subtle;
    const source = await subtle.importKey('raw', typeof mediaKey === 'string'
      ? Uint8Array.from(atob(mediaKey), c => c.charCodeAt(0)) : bytes(mediaKey), 'HKDF', false, ['deriveBits']);
    const keys = new Uint8Array(await subtle.deriveBits({name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32),
      info: new TextEncoder().encode('WhatsApp Audio Keys')}, source, 640));
    const iv = keys.subarray(0, 16);
    const cipher = await subtle.importKey('raw', keys.subarray(16, 48), 'AES-CBC', false, ['encrypt']);
    const macKey = await subtle.importKey('raw', keys.subarray(48, 80), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
    const encrypted = new Uint8Array(await subtle.encrypt({name: 'AES-CBC', iv}, cipher, ogg));
    const mac = async (prefix, data) => {
      const input = new Uint8Array(prefix.length + data.length);
      input.set(prefix);
      input.set(data, prefix.length);
      return new Uint8Array(await subtle.sign('HMAC', macKey, input)).subarray(0, 10);
    };
    const signed = new Uint8Array(encrypted.length + 10);
    signed.set(encrypted);
    signed.set(await mac(iv, encrypted), encrypted.length);
    if (await sha256(signed) !== base64(encryptedHash)) throw new Error(failed);
    const tags = new Uint8Array(Math.ceil(encrypted.length / 65536) * 10);
    for (let offset = 0; offset < encrypted.length; offset += 65536) {
      const prefix = offset ? encrypted.subarray(offset - 16, offset) : iv;
      tags.set(await mac(prefix, encrypted.subarray(offset, offset + 65536)), offset / 65536 * 10);
    }
    return base64(tags);
  }

  async function selfChat(chats) {
    const me = lookup('WAWebUserPrefsMeUser');
    let wid;
    for (const get of [() => me?.getMaybeMePnUser?.(), () => me?.getMaybeMeLidUser?.(), () => me?.getMeUserOrThrow?.()]) {
      let candidate;
      try { candidate = get(); } catch { continue; }
      if (!candidate) continue;
      wid ??= candidate;
      const chat = chats.get(candidate);
      if (chat) return chat;
    }
    if (!wid) return null;
    const found = await lookup('WAWebFindChatAction')?.findOrCreateLatestChat?.(wid, 'forwardSelectedModals');
    return found?.chat ?? found;
  }

  try {
    const deadline = Date.now() + 14000;
    let chats, opaque, MediaPrep, uploader, metrics;
    while (Date.now() < deadline) {
      if (loggedOut()) return {error: 'Log in to WhatsApp Web first'};
      useWebpack();
      chats = lookup('WAWebChatCollection')?.ChatCollection;
      opaque = unwrap(lookup('WAWebMediaOpaqueData'));
      const prep = lookup('WAWebMediaPrep');
      MediaPrep = prep?.MediaPrep ?? unwrap(prep);
      metrics = unwrap(lookup('WAWebCreateMediaUploadMetrics'));
      const main = unwrap(lookup('WAWebUploadManagerMainThread'));
      uploader = typeof main?.encryptAndUpload === 'function' ? main : unwrap(lookup('WAWebUploadManager'));
      if (chats && typeof opaque?.createFromData === 'function' && typeof MediaPrep?.prototype?.sendToChat === 'function' &&
          typeof uploader?.encryptAndUpload === 'function') break;
      await wait(250);
    }
    if (!chats || typeof opaque?.createFromData !== 'function' || typeof MediaPrep?.prototype?.sendToChat !== 'function' ||
        typeof uploader?.encryptAndUpload !== 'function') return {error: failed};

    const chat = payload.toSelf ? await selfChat(chats) : chats.getActive?.();
    if (!chat) return {error: payload.toSelf ? failed : 'Open a chat in WhatsApp Web first'};
    if (chat.isReadOnly || chat.canSend === false) return {error: 'This chat cannot receive stickers'};

    const ogg = bytes(payload.ogg);
    const webp = bytes(payload.webp);
    const audioType = 'audio/ogg; codecs=opus';
    const mediaBlob = await opaque.createFromData(new Blob([webp], {type: 'image/webp'}), 'image/webp');
    const origin = unwrap(lookup('WAWebMediaGetUploadOriginForChat'));
    const stub = new Proxy(() => {}, {get: () => stub});
    const upload = {
      blob: new Blob([ogg], {type: audioType}),
      type: lookup('WAWebMmsMediaTypes')?.MEDIA_TYPES?.AUDIO ?? 'audio',
      signal: AbortSignal.timeout(25000), uploadQpl: stub,
      uploadOrigin: typeof origin === 'function' ? origin(chat) : 1,
      userUploadAttemptCount: 0, forwardedFromWeb: false, isViewOnce: false, isHdPhoto: false
    };
    const media = await uploader.encryptAndUpload(upload, typeof metrics === 'function' ? metrics(upload) : undefined);
    const encryptedHash = media?.encFilehash ?? media?.fileEncSha256 ?? media?.fileEncSHA256;
    if (!media?.mediaKey || !media?.directPath || !encryptedHash) return {error: failed};
    const stickerAudio = {
      deprecatedMms3Url: media.url, directPath: media.directPath, mediaKey: base64(media.mediaKey),
      mediaKeyTimestamp: media.mediaKeyTimestamp, filehash: await sha256(ogg), encFilehash: base64(encryptedHash),
      size: ogg.length, mimetype: audioType, duration: Math.ceil(payload.duration - 1e-8),
      streamingSidecar: media.streamingSidecar ? base64(media.streamingSidecar)
        : await sidecar(ogg, media.mediaKey, encryptedHash)
    };
    await wait(1500);
    if (!payload.toSelf && chats.getActive?.() !== chat) {
      return {error: 'The open chat changed. Open the chat you want and try again'};
    }
    enableSoundStickers();
    const sound = lookup('WAWebSoundStickerUtils');
    if (sound?.isCompleteStickerAudio && !sound.isCompleteStickerAudio(stickerAudio)) return {error: failed};
    const prepared = new MediaPrep('sticker', Promise.resolve({
      type: 'sticker', mediaBlob, mimetype: 'image/webp', size: webp.length,
      fullWidth: 512, fullHeight: 512, isAnimated: true, emojis: ['🔊']
    }));
    started = true;
    const receipt = await prepared.sendToChat({chat, options: {stickerAudio}});
    const ok = lookup('WAWebSendMsgResultAction')?.SendMsgResult?.OK;
    if (ok !== undefined && receipt?.messageSendResult !== undefined && receipt.messageSendResult !== ok) return {error: failed};
    const sent = receipt?.msg;
    if (!sent || !(sent.stickerAudio || sent.attributes?.stickerAudio)) return {error: uncertain};
    const sentAck = lookup('WAWebAck')?.ACK?.SENT ?? 1;
    const ackDeadline = Date.now() + 20000;
    while (Date.now() < ackDeadline) {
      const ack = sent.ack ?? sent.attributes?.ack;
      if (ack >= sentAck) return {ok: true};
      if (ack < 0) return {error: failed};
      await wait(250);
    }
    return {error: uncertain};
  } catch {
    return {error: started ? uncertain : failed};
  } finally {
    for (const undo of restore.reverse()) { try { undo(); } catch {} }
    delete window[busy];
  }
}
