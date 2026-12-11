import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const METHOD_STYLES: Record<string, string> = {
  GET: "border-emerald-200 bg-emerald-50 text-emerald-700",
  POST: "border-sky-200 bg-sky-50 text-sky-700",
  PUT: "border-amber-200 bg-amber-50 text-amber-800",
  PATCH: "border-amber-200 bg-amber-50 text-amber-800",
  DELETE: "border-red-200 bg-red-50 text-red-700",
  OPTIONS: "border-zinc-200 bg-zinc-100 text-zinc-700",
  HEAD: "border-zinc-200 bg-zinc-100 text-zinc-700",
};

export function MethodBadge({
  method,
  className,
}: {
  method: string;
  className?: string;
}) {
  const upper = method.toUpperCase();
  return (
    <Badge
      variant="outline"
      className={cn(
        "font-mono text-[11px] font-semibold tracking-wide px-1.5 py-0.5 rounded-md",
        METHOD_STYLES[upper] ?? "border-zinc-200 bg-zinc-100 text-zinc-700",
        className
      )}
    >
      {upper}
    </Badge>
  );
}
