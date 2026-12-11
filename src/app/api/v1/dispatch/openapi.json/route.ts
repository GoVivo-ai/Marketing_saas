import { NextResponse } from "next/server";
import { openApi } from "@/lib/dispatch/api-spec";

/** GET /api/v1/dispatch/openapi.json — the API's contract (no key needed; it holds no data). */
export function GET(req: Request) {
  return NextResponse.json(openApi(new URL(req.url).origin));
}
