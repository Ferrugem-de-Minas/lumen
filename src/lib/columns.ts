/**
 * Which columns of a list are hidden, like the column menu of Lens.
 * The saved list wins; without it, the columns marked `hidden` in the catalog start hidden.
 * The name column is always shown.
 */
export interface ColumnInfo {
  key: string;
  hidden?: boolean;
}

export function hiddenColumns(cols: ColumnInfo[], saved?: string[]): Set<string> {
  const h = new Set(saved ?? cols.filter((c) => c.hidden).map((c) => c.key));
  h.delete("name");
  return h;
}

/** The new saved list after showing or hiding one column, in the order of the columns. */
export function toggleColumn(cols: ColumnInfo[], saved: string[] | undefined, key: string): string[] {
  const h = hiddenColumns(cols, saved);
  if (key !== "name") h.has(key) ? h.delete(key) : h.add(key);
  return cols.map((c) => c.key).filter((k) => h.has(k));
}
