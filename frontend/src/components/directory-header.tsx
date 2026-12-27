import { RefreshCw, Settings } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FileSortMenu } from "@/components/file-sort-menu";
import type { FileSort } from "@/lib/file-sort";

export function DirectoryHeader({
  isMobile, accounts, activeAccountId, onAccountChange,
  fileSort, onFileSortChange, loading, refreshing, onRefresh, onSettings,
}: {
  isMobile: boolean;
  accounts: { id: string; name: string }[];
  activeAccountId: string;
  onAccountChange: (value: string) => void;
  fileSort: FileSort;
  onFileSortChange: (value: FileSort) => void;
  loading: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onSettings: () => void;
}) {
  const activeAccount = accounts.find(account => account.id === activeAccountId);
  const size = isMobile ? "icon" : "default";
  return (
    <header className="app-header">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {!isMobile && <div className="shrink-0 font-semibold">Drive Player</div>}
        <Select
          items={accounts.map(account => ({ value: account.id, label: account.name }))}
          value={activeAccountId}
          onValueChange={value => { if (value) onAccountChange(value); }}
        >
          <SelectTrigger size="default" className="w-40 min-w-0 max-w-full" aria-label="网盘切换">
            <SelectValue className="min-w-0"><span className="truncate">{activeAccount?.name}</span></SelectValue>
          </SelectTrigger>
          <SelectContent side="bottom" align="start" sideOffset={4} alignItemWithTrigger={false}>
            <SelectGroup>
              {accounts.map(account => <SelectItem key={account.id} value={account.id}>{account.name}</SelectItem>)}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button variant="outline" size={size} className="cursor-pointer" onClick={onRefresh} disabled={loading} aria-label="刷新目录" title="刷新目录">
          <RefreshCw className={refreshing ? "animate-spin" : ""} />
          {!isMobile && "刷新"}
        </Button>
        <FileSortMenu value={fileSort} iconOnly={isMobile} onChange={onFileSortChange} />
        <Button variant="outline" size={size} className="cursor-pointer" onClick={onSettings} aria-label="设置" title="设置">
          <Settings />
          {!isMobile && "设置"}
        </Button>
      </div>
    </header>
  );
}
