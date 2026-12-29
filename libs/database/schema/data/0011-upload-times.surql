-- data/0011-upload-times.surql (runs once; recorded in _migration by the runner, in the same
-- transaction). MA4 D (Joel, 2026-12-29): each file's wait before a Moderator can approve it is
-- stored on its row (storyFile.reviewableFrom), and an Admin sets the three upload times.
--   * Every file row made before this keeps the wait its link really had: the last link given out
--     for it (`at`, or `renewedAt`) plus the link's old length, 10 minutes for a picture and an
--     hour for a video, an audio file or an audio story's picture video. New links get the new
--     times (storyFile_link).
--   * A settings row whose largest picture file is over 3,240,000 bytes (what the default 16,200
--     seconds allow at 200 bytes a second, submissionSettings_check) gets a picture upload time
--     that fits it, at most 35,400 seconds; any other row is left as it is. A largest picture file over 7,080,000 bytes (35,400 seconds'
--     worth) comes down to that, the most the new check allows. The video and audio times take
--     their defaults (fn::settings::submission) until an Admin saves the limits.
UPDATE storyFile SET reviewableFrom = array::max([at, renewedAt]) + 10m
  WHERE reviewableFrom = NONE AND format = 'image';
UPDATE storyFile SET reviewableFrom = array::max([at, renewedAt]) + 1h
  WHERE reviewableFrom = NONE AND format != 'image';

LET $settings = (SELECT imageMaxBytes FROM ONLY submissionSettings:current);
IF $settings != NONE AND $settings.imageMaxBytes > 3240000 {
  LET $bytes = math::min([$settings.imageMaxBytes, 7080000]);
  LET $seconds = math::max([16200, <int> math::ceil($bytes * 0.005)]);
  UPDATE submissionSettings:current SET imageMaxBytes = $bytes, imageMaxUploadSeconds = $seconds;
};
