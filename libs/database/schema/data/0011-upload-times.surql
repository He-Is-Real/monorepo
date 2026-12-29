-- data/0011-upload-times.surql (runs once; recorded in _migration by the runner, in the same
-- transaction). MA4 D (Joel, 2026-12-29): each file's wait before a Moderator can approve it is
-- stored on its row (storyFile.reviewableFrom), and an Admin sets the three upload times.
--   * Every file row made before this gets a wait from the last link given out for it (`at`, or
--     `renewedAt`): a picture's by the formula with its default upload time (10 minutes to start,
--     then 4 h 30 min), a video's, an audio file's or an audio story's picture video's the hour its
--     link really had. New links get the new times (storyFile_link).
--   * The settings row gets the three upload times: their defaults, except that a largest picture
--     file over 3,240,000 bytes (what the default 16,200 seconds allow at 200 bytes a second,
--     submissionSettings_check) gets a picture time that fits it. A largest picture file over
--     7,080,000 bytes (35,400 seconds' worth) comes down to that, the most the new check allows.
UPDATE storyFile SET reviewableFrom = array::max([at, renewedAt]) + 10m + 16200s
  WHERE reviewableFrom = NONE AND format = 'image';
UPDATE storyFile SET reviewableFrom = array::max([at, renewedAt]) + 1h
  WHERE reviewableFrom = NONE AND format != 'image';

LET $settings = (SELECT * FROM ONLY submissionSettings:current);
IF $settings != NONE {
  LET $bytes = math::min([$settings.imageMaxBytes, 7080000]);
  UPDATE submissionSettings:current SET imageMaxBytes = $bytes,
    imageMaxUploadSeconds = math::max([16200, <int> math::ceil($bytes * 0.005)]),
    audioMaxUploadSeconds = $settings.audioMaxUploadSeconds ?? 7200,
    videoMaxUploadSeconds = $settings.videoMaxUploadSeconds ?? 35400;
};
