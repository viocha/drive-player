import { ArrowDownUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuRadioGroup, DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import { FILE_SORT_OPTIONS, normalizeFileSort, type FileSort } from "@/lib/file-sort";

export function FileSortMenu({ value, iconOnly = false, onChange }: {
  value: FileSort; iconOnly?: boolean;
  onChange: (value: FileSort) => void;
}) {
  const title = "文件排序：" + FILE_SORT_OPTIONS.find(item => item.value === value)?.label;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={
        <Button variant="outline" size={iconOnly ? "icon" : "default"} className="cursor-pointer" aria-label={title} title={title}>
          <ArrowDownUp />
          {!iconOnly && "排序"}
        </Button>
      } />
      <DropdownMenuContent align="end" className="w-max min-w-0">
        <DropdownMenuRadioGroup value={value} onValueChange={next => onChange(normalizeFileSort(next))}>
          {FILE_SORT_OPTIONS.map(item => <DropdownMenuRadioItem key={item.value} value={item.value} className="cursor-pointer whitespace-nowrap">{item.label}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
