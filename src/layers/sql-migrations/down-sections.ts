/** A line that starts the up or down section of a dbmate (`-- migrate:down`) or goose (`-- +goose Down`) file. */
const SECTION_MARKER = /^--\s*(?:migrate:|\+goose\s+)(up|down)(?:\s.*)?\r?$/i;

/**
 * The text of a migration with the lines of its down sections blanked: they undo the migration and do
 * not run on a deploy. Line numbers stay true.
 */
export function blankDownSections(text: string): string {
  let isDown = false;
  return text
    .split("\n")
    .map((line) => {
      const marker = SECTION_MARKER.exec(line)?.[1];
      if (marker !== undefined) isDown = marker.toLowerCase() === "down";
      return isDown ? "" : line;
    })
    .join("\n");
}
