import { withApiLogging } from "@/lib/api-logging";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "../../../../../lib/admin-auth";
import { deleteBenchmarkValuesBySource } from "../../../../../lib/admin-service";

const schema = z.object({
  source: z.string().optional().default(""),
  deleteEmptySource: z.boolean().optional().default(false)
});

export function POST(request: Request) {
  return withApiLogging(request, "api.admin.debug.delete-source", () => handlePOST(request));
}

async function handlePOST(request: Request) {
  const denied = await requireAdmin(request);
  if (denied) return denied;

  const body = await request.json().catch(() => null);
  const parsed = schema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  if (parsed.data.source.trim().length === 0 && !parsed.data.deleteEmptySource) {
    return NextResponse.json(
      { error: "删除空 source 数据必须显式传入 deleteEmptySource: true" },
      { status: 400 }
    );
  }

  const result = await deleteBenchmarkValuesBySource(parsed.data.source);
  return NextResponse.json(result);
}
