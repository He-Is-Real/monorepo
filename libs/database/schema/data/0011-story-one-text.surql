-- data/0011-story-one-text.surql (runs once; recorded in _migration by the runner, in the same
-- transaction). BWF1 (the owner, 2026-12-28): a story has one text, its body. The schema step has
-- removed story.description, which leaves the stored values; this script
--   * moves a description into the body of a story whose body is missing or blank (a body with
--     words wins), and removes every stored description;
--   * builds every published story's search words again, without the description.
-- It is nobody's edit: a system user's write keeps updatedAt, and the status pointer is off the
-- story while its words move, so story_words_changed adds no "words changed" entry to a sent
-- story that is being edited. The version does step, so a page open on the story reads it again.
LET $old = (SELECT id, description, body, currentStatus FROM story WHERE description != NONE);
FOR $s IN $old {
  LET $moved = fn::text::trimmed_length($s.body) = 0 AND fn::text::trimmed_length($s.description) > 0;
  LET $editing = fn::story::status_of($s) = 'editing';
  IF $moved AND $editing {
    UPDATE $s.id SET currentStatus = NONE, body = $s.description, description = NONE;
    UPDATE $s.id SET currentStatus = $s.currentStatus;
  } ELSE IF $moved {
    UPDATE $s.id SET body = $s.description, description = NONE;
  } ELSE {
    UPDATE $s.id SET description = NONE;
  };
};
LET $published = (SELECT VALUE story FROM storySearch);
FOR $id IN $published { LET $done = fn::story::sync_search($id); };
