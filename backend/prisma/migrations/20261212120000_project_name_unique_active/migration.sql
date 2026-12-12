-- Project names must be unique among non-archived projects, ignoring case.
-- Archiving a project frees its name for reuse.
--
-- Prisma's schema language cannot express an expression/partial index, so this
-- index lives only in SQL (see the note on model Project in schema.prisma).
-- Creation fails if active duplicates already exist; rename or archive them first:
--   SELECT lower(name), count(*) FROM "Project" WHERE NOT "isArchived" GROUP BY 1 HAVING count(*) > 1;
CREATE UNIQUE INDEX "Project_name_active_ci_key"
  ON "Project" (lower("name"))
  WHERE "isArchived" = false;
