const YOUTUBE_VIDEO_URL_REGEX =
  /^https?:\/\/(?:(?:www\.|m\.)?youtube\.com\/watch\?(?:[^#\s]*&)?v=[\w-]{11}(?:[&#][^\s]*)?|(?:www\.|m\.)?youtube\.com\/(?:shorts|embed|live)\/[\w-]{11}(?:[?&#][^\s]*)?|youtu\.be\/[\w-]{11}(?:[?&#][^\s]*)?)$/i;
const TIKTOK_VIDEO_URL_REGEX =
  /^https?:\/\/(?:(?:www|m|vm|vt)\.)?tiktok\.com(?:\/[^?#\s]*)?(?:[?#][^\s]*)?$/i;

export type VideoPlatform = 'youtube' | 'tiktok' | 'instagram' | 'facebook' | 'snapchat';

export function getVideoPlatform(url: string): VideoPlatform | null {
  const normalizedUrl = url.toLowerCase();
  if (YOUTUBE_VIDEO_URL_REGEX.test(url)) {
    return 'youtube';
  }
  if (TIKTOK_VIDEO_URL_REGEX.test(url)) {
    return 'tiktok';
  }
  if (normalizedUrl.includes('instagram.com')) {
    return 'instagram';
  }
  if (normalizedUrl.includes('facebook.com')) {
    return 'facebook';
  }
  if (normalizedUrl.includes('snapchat.com')) {
    return 'snapchat';
  }
  return null;
}
