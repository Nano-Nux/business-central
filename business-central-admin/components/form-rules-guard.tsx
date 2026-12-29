"use client";

import { useEffect } from "react";
import { watchFormRules } from "@/lib/form-rules";

export function FormRulesGuard() {
  useEffect(() => watchFormRules(document), []);
  return null;
}
