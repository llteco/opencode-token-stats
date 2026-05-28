import { type Plugin, tool } from "@opencode-ai/plugin";
import { Database } from "bun:sqlite";
import path from "path";
import os from "os";

function getDbPath() {
  return path.join(os.homedir(), ".local", "share", "opencode", "opencode.db");
}

function formatTable(data: any[], headers: string[]): string {
  if (data.length === 0) return "No data found.";

  const widths = headers.map((h, i) => {
    const values = data.map(row => String(row[Object.keys(row)[i]] ?? ""));
    return Math.max(h.length, ...values.map(v => v.length));
  });

  const lines: string[] = [];
  const headerRow = headers.map((h, i) => h.padEnd(widths[i])).join(" | ");
  lines.push(headerRow);
  lines.push("-".repeat(headerRow.length));

  for (const row of data) {
    const keys = Object.keys(row);
    const rowStr = keys.map((k, i) => {
      const val = String(row[k] ?? "");
      return val.padEnd(widths[i]);
    }).join(" | ");
    lines.push(rowStr);
  }

  return lines.join("\n");
}

const tokenStatsTool = tool({
  description: "Query opencode token usage statistics from the local database. Supports daily, weekly, monthly, and by-model breakdowns.",
  args: {
    period: tool.schema.enum(["day", "week", "month", "model"]).describe("Time period for grouping statistics"),
    limit: tool.schema.number().optional().describe("Number of periods to return (default: 30)"),
    format: tool.schema.enum(["table", "json"]).optional().describe("Output format (default: table)"),
  },
  async execute(args, context) {
    const period = args.period ?? "day";
    const limit = args.limit ?? 30;
    const format = args.format ?? "table";

    const dbPath = getDbPath();
    const db = new Database(dbPath, { readonly: true });

    try {
      let sql: string;

      if (period === "model") {
        sql = `
          SELECT 
            model as period,
            COUNT(*) as sessions,
            SUM(tokens_input) as tokens_input,
            SUM(tokens_output) as tokens_output,
            SUM(tokens_reasoning) as tokens_reasoning,
            SUM(tokens_cache_read) as tokens_cache_read,
            SUM(tokens_cache_write) as tokens_cache_write,
            SUM(cost) as cost
          FROM session
          WHERE model IS NOT NULL
          GROUP BY model
          ORDER BY (SUM(tokens_input) + SUM(tokens_output) + SUM(tokens_reasoning) + SUM(tokens_cache_read) + SUM(tokens_cache_write)) DESC
          LIMIT ${limit}
        `;
      } else {
        const timeFormat = period === "day"
          ? "date(time_created / 1000, 'unixepoch', 'localtime')"
          : period === "week"
          ? "strftime('%Y-W%W', time_created / 1000, 'unixepoch', 'localtime')"
          : "strftime('%Y-%m', time_created / 1000, 'unixepoch', 'localtime')";

        sql = `
          SELECT 
            ${timeFormat} as period,
            COUNT(*) as sessions,
            SUM(tokens_input) as tokens_input,
            SUM(tokens_output) as tokens_output,
            SUM(tokens_reasoning) as tokens_reasoning,
            SUM(tokens_cache_read) as tokens_cache_read,
            SUM(tokens_cache_write) as tokens_cache_write,
            SUM(cost) as cost
          FROM session
          WHERE time_created IS NOT NULL
          GROUP BY period
          ORDER BY period DESC
          LIMIT ${limit}
        `;
      }

      const stmt = db.query(sql);
      const rows = stmt.all() as any[];

      if (rows.length === 0) {
        return "No token usage data found in the database.";
      }

      for (const row of rows) {
        row.total_tokens = (row.tokens_input || 0) + (row.tokens_output || 0) +
                           (row.tokens_reasoning || 0) + (row.tokens_cache_read || 0) +
                           (row.tokens_cache_write || 0);
      }

      const totalSessions = rows.reduce((sum, r) => sum + (r.sessions || 0), 0);
      const totalTokens = rows.reduce((sum, r) => sum + (r.total_tokens || 0), 0);
      const totalInput = rows.reduce((sum, r) => sum + (r.tokens_input || 0), 0);
      const totalOutput = rows.reduce((sum, r) => sum + (r.tokens_output || 0), 0);
      const totalCost = rows.reduce((sum, r) => sum + (r.cost || 0), 0);

      if (format === "json") {
        return JSON.stringify({
          period,
          summary: { totalSessions, totalTokens, totalInput, totalOutput, totalCost },
          data: rows,
        }, null, 2);
      }

      const headers = period === "model"
        ? ["Model", "Sessions", "Input", "Output", "Total", "Cost($)"]
        : ["Period", "Sessions", "Input", "Output", "Total", "Cost($)"];

      const tableData = rows.map(row => ({
        [headers[0]]: row.period,
        [headers[1]]: row.sessions,
        [headers[2]]: row.tokens_input?.toLocaleString() ?? "0",
        [headers[3]]: row.tokens_output?.toLocaleString() ?? "0",
        [headers[4]]: row.total_tokens?.toLocaleString() ?? "0",
        [headers[5]]: row.cost?.toFixed(4) ?? "0.0000",
      }));

      const table = formatTable(tableData, headers);
      const summary = `\nSummary: ${totalSessions} sessions | ${totalTokens.toLocaleString()} tokens | $${totalCost.toFixed(4)}`;

      return `**Token Usage Statistics (${period})**\n\n\`\`\`\n${table}\n\`\`\`${summary}`;

    } finally {
      db.close();
    }
  },
});

export const TokenStatsPlugin: Plugin = async (ctx) => {
  return {
    tool: {
      token_stats: tokenStatsTool,
    },
  };
};
