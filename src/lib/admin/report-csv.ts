// Branch-scoped CSV export for the operations report.
// Pure formatting only: values come from operationsReport and no secrets are read.
function csvCell(value: unknown): string {
  const raw = typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value ?? '');
  return `"${raw.replaceAll('"', '""')}"`;
}

export function reportCsv(report: Record<string, unknown>): string {
  const lines: string[] = ['section,metric,value,notes'];
  const push = (section: string, metric: string, value: unknown, notes = '') => {
    lines.push([section, metric, value, notes].map(csvCell).join(','));
  };
  const generatedAt = String(report.generatedAt ?? '');
  const customers = (report.customers ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(customers)) push('customers', key, value, generatedAt);
  const financial = (report.financial ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(financial)) push('financial', key, value);
  const aging = (report.aging ?? {}) as Record<string, Record<string, unknown>>;
  for (const [bucket, row] of Object.entries(aging)) {
    push('receivables_aging', `${bucket}.count`, row?.count ?? 0);
    push('receivables_aging', `${bucket}.cents`, row?.cents ?? 0);
  }
  const retention = (report.retention ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(retention)) push('retention', key, value);
  const conversion = (report.conversion ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(conversion)) {
    if (key === 'stageCounts' && value && typeof value === 'object') {
      for (const [stage, count] of Object.entries(value as Record<string, unknown>)) {
        push('pipeline_stage', stage, count);
      }
    } else {
      push('conversion', key, value);
    }
  }
  for (const row of (report.leadSources as Array<Record<string, unknown>> | undefined) ?? []) {
    push('lead_source', String(row.source ?? ''), row.total ?? 0, `open=${row.open ?? 0};won=${row.won ?? 0};lost=${row.lost ?? 0};winRate=${row.winRatePercent ?? ''};valueCents=${row.pipelineValueCents ?? 0}`);
  }
  const labor = (report.labor ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(labor)) {
    if (key === 'employees' && Array.isArray(value)) {
      for (const row of value as Array<Record<string, unknown>>) {
        push('employee_labor', String(row.displayName ?? ''), row.workHours ?? 0, `breakHours=${row.breakHours ?? 0}`);
      }
    } else if (key === 'durationVariance' || key === 'schedulingUtilization') {
      for (const [subKey, subValue] of Object.entries((value ?? {}) as Record<string, unknown>)) {
        push(`labor.${key}`, subKey, subValue);
      }
    } else {
      push('labor', key, value);
    }
  }
  const worker = (report.workerReliability ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(worker)) push('worker_reliability', key, value);
  const quality = (report.quality ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(quality)) push('quality', key, value);
  const profitability = (report.profitability ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(profitability)) {
    if (key === 'missingCostCategories' && Array.isArray(value)) {
      push('profitability', key, (value as unknown[]).join('; '));
    } else {
      push('profitability', key, value);
    }
  }
  for (const row of (report.monthly as Array<Record<string, unknown>> | undefined) ?? []) {
    push('monthly_collected', String(row.month ?? ''), row.payment_cents ?? 0, `payments=${row.payment_count ?? 0}`);
  }
  for (const row of (report.payments as Array<Record<string, unknown>> | undefined) ?? []) {
    push('payment_mix', `${String(row.provider ?? '')}.${String(row.status ?? '')}`, row.total_cents ?? 0, `count=${row.count ?? 0}`);
  }
  return lines.join('\n');
}

