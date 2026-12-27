import type { FileEntry } from "../../bindings/drive-player";

export const FILE_SORT_OPTIONS = [
  { value: "name-asc", label: "名称升序" },
  { value: "name-desc", label: "名称降序" },
  { value: "size-asc", label: "大小升序" },
  { value: "size-desc", label: "大小降序" },
  { value: "modifiedAt-asc", label: "修改时间升序" },
  { value: "modifiedAt-desc", label: "修改时间降序" },
] as const;
export type FileSort = typeof FILE_SORT_OPTIONS[number]["value"];

export function normalizeFileSort(value: string | undefined): FileSort {
  return FILE_SORT_OPTIONS.find(option => option.value === value)?.value ?? "name-asc";
}

const nameCollator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
const compareName = (a: FileEntry, b: FileEntry) =>
  nameCollator.compare(a.name, b.name) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

// 文件夹始终置顶。缺失的大小或修改时间置于同类末尾，不将其视为 0。
export function sortFileEntries(entries: readonly FileEntry[], sort: FileSort): FileEntry[] {
  const [by, order] = sort.split("-");
  const direction = order === "desc" ? -1 : 1;
  const sorted = entries.map(entry => ({
    entry,
    metric: by === "modifiedAt" ? Date.parse(entry.modifiedAt) : by === "size"
      ? entry.isDirectory || !Number.isFinite(entry.size) || entry.size <= 0 ? NaN : entry.size
      : NaN,
  }));
  sorted.sort((a, b) => {
    if (a.entry.isDirectory !== b.entry.isDirectory) return a.entry.isDirectory ? -1 : 1;
    if (by === "name") return direction * compareName(a.entry, b.entry);
    const knownA = Number.isFinite(a.metric), knownB = Number.isFinite(b.metric);
    if (knownA !== knownB) return knownA ? -1 : 1;
    if (knownA && a.metric !== b.metric) return direction * (a.metric - b.metric);
    // 相同或未知大小/时间以名称升序稳定排序。
    return compareName(a.entry, b.entry);
  });
  return sorted.map(item => item.entry);
}
