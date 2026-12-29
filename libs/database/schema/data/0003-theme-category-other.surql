-- data/0003-theme-category-other.surql (runs once; recorded in _migration by the runner, in the
-- same transaction). The fixed Other category, which nobody may rename or delete, and where a
-- deleted category's themes go (themes plan v3).
CREATE themeCategory:other SET name = 'Other';
