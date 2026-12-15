use std::io::IsTerminal;

use owo_colors::OwoColorize;

use crate::error::AegisError;

#[derive(Debug, Clone, Copy)]
pub struct Ui {
    pub color: bool,
    pub json: bool,
    pub quiet: bool,
}

impl Ui {
    pub fn new(no_color_flag: bool, json: bool, quiet: bool) -> Self {
        let no_color_env = std::env::var_os("NO_COLOR").is_some();
        let is_tty = std::io::stdout().is_terminal();
        let color = !no_color_flag && !no_color_env && !json && is_tty;
        Self { color, json, quiet }
    }

    pub fn ok_header(&self, title: &str) {
        if self.quiet || self.json {
            return;
        }
        println!();
        if self.color {
            println!(
                "  {} {}  {}",
                "✓".green().bold(),
                title.bold(),
                "[mock]".dimmed()
            );
        } else {
            println!("  [OK] {title}  [mock]");
        }
        println!();
    }

    pub fn section_header(&self, title: &str, subtitle: Option<&str>) {
        if self.quiet || self.json {
            return;
        }
        println!();
        match (self.color, subtitle) {
            (true, Some(sub)) => {
                println!(
                    "  {}  {}  {}",
                    title.cyan().bold(),
                    sub.dimmed(),
                    "[mock]".dimmed()
                );
            }
            (true, None) => {
                println!("  {}  {}", title.cyan().bold(), "[mock]".dimmed());
            }
            (false, Some(sub)) => println!("  {title}  {sub}  [mock]"),
            (false, None) => println!("  {title}  [mock]"),
        }
        println!();
    }

    pub fn kv(&self, key: &str, value: &str) {
        if self.quiet || self.json {
            return;
        }
        if self.color {
            println!("  {:16} {}", key.dimmed(), value);
        } else {
            println!("  {key:16} {value}");
        }
    }

    pub fn kv_accent(&self, key: &str, value: &str) {
        if self.quiet || self.json {
            return;
        }
        if self.color {
            println!("  {:16} {}", key.dimmed(), value.cyan().bold());
        } else {
            println!("  {key:16} {value}");
        }
    }

    pub fn status_badge(&self, status: &str) -> String {
        match (status, self.color) {
            ("active", true) => format!("{} {}", "●".green(), "active".green()),
            ("revoked", true) => format!("{} {}", "✕".red(), "revoked".red()),
            ("expired", true) => format!("{} {}", "◌".yellow(), "expired".yellow()),
            ("active", false) => "* active".to_string(),
            ("revoked", false) => "x revoked".to_string(),
            ("expired", false) => "o expired".to_string(),
            (other, _) => other.to_string(),
        }
    }

    pub fn format_groups(&self, groups: &[String]) -> String {
        if groups.is_empty() {
            return if self.color {
                format!("{}", "(none)".dimmed())
            } else {
                "(none)".to_string()
            };
        }
        if self.color {
            groups
                .iter()
                .map(|g| format!("{}", g.magenta()))
                .collect::<Vec<_>>()
                .join(&format!("{}", ", ".dimmed()))
        } else {
            groups.join(", ")
        }
    }

    pub fn files_block(&self, dir_display: &str, files: &[(&str, &str)]) {
        if self.quiet || self.json {
            return;
        }
        println!();
        if self.color {
            println!("  {} {}", "Written to".dimmed(), dir_display.bold());
        } else {
            println!("  Written to {dir_display}");
        }
        let max_name = files.iter().map(|(n, _)| n.len()).max().unwrap_or(10);
        for (name, desc) in files {
            if self.color {
                println!(
                    "    {:width$}   {}",
                    name.cyan(),
                    desc.dimmed(),
                    width = max_name
                );
            } else {
                println!("    {name:width$}   {desc}", width = max_name);
            }
        }
    }

    pub fn secret_box(&self, label: &str, secret: &str) {
        if self.quiet || self.json {
            return;
        }
        println!();
        let inner_len = secret.len().max(label.len()) + 4;
        let top = format!("┌{}┐", "─".repeat(inner_len));
        let bot = format!("└{}┘", "─".repeat(inner_len));
        if self.color {
            println!("  {}", label.yellow().bold());
            println!("  {}", top.yellow());
            println!(
                "  {}  {:width$}  {}",
                "│".yellow(),
                secret.bold(),
                "│".yellow(),
                width = inner_len - 4
            );
            println!("  {}", bot.yellow());
        } else {
            println!("  {label}");
            println!("  {top}");
            println!("  │  {:width$}  │", secret, width = inner_len - 4);
            println!("  {bot}");
        }
    }

    pub fn warn(&self, msg: &str) {
        if self.json {
            return;
        }
        if self.color {
            eprintln!("  {} {}", "!".yellow().bold(), msg.yellow());
        } else {
            eprintln!("  [WARN] {msg}");
        }
    }

    pub fn hint(&self, msg: &str) {
        if self.quiet || self.json {
            return;
        }
        println!();
        if self.color {
            println!("  {} {}", "→".dimmed(), msg.dimmed());
        } else {
            println!("  -> {msg}");
        }
    }

    pub fn print_table(&self, headers: &[&str], rows: &[Vec<(String, usize)>]) {
        if self.quiet || self.json {
            return;
        }
        let mut widths: Vec<usize> = headers.iter().map(|h| h.len()).collect();
        for row in rows {
            for (i, (_, vis_len)) in row.iter().enumerate() {
                if *vis_len > widths[i] {
                    widths[i] = *vis_len;
                }
            }
        }

        // Header line
        let mut header_line = String::from("  ");
        for (i, h) in headers.iter().enumerate() {
            let pad = widths[i].saturating_sub(h.len());
            if self.color {
                header_line.push_str(&format!("{}{}", h.dimmed().bold(), " ".repeat(pad)));
            } else {
                header_line.push_str(h);
                header_line.push_str(&" ".repeat(pad));
            }
            if i + 1 < headers.len() {
                header_line.push_str("   ");
            }
        }
        println!("{header_line}");

        // Rule line
        let total_width: usize = widths.iter().sum::<usize>() + (headers.len().saturating_sub(1)) * 3;
        if self.color {
            println!("  {}", "─".repeat(total_width).dimmed());
        } else {
            println!("  {}", "-".repeat(total_width));
        }

        // Rows
        for row in rows {
            let mut line = String::from("  ");
            for (i, (rendered, vis_len)) in row.iter().enumerate() {
                let pad = widths[i].saturating_sub(*vis_len);
                line.push_str(rendered);
                if i + 1 < row.len() {
                    line.push_str(&" ".repeat(pad + 3));
                }
            }
            println!("{line}");
        }
    }

    pub fn print_error(&self, err: &AegisError) {
        if self.json {
            let payload = serde_json::json!({
                "error": err.message,
                "code": err.code as i32,
                "hint": err.hint,
            });
            eprintln!("{}", serde_json::to_string_pretty(&payload).unwrap_or_default());
            return;
        }
        let use_color = self.color && std::io::stderr().is_terminal();
        eprintln!();
        if use_color {
            eprintln!("  {} {}", "✕ error:".red().bold(), err.message.bold());
            if let Some(hint) = &err.hint {
                eprintln!("    {} {}", "hint:".dimmed(), hint.dimmed());
            }
        } else {
            eprintln!("  error: {}", err.message);
            if let Some(hint) = &err.hint {
                eprintln!("    hint: {hint}");
            }
        }
        eprintln!();
    }

    pub fn print_json<T: serde::Serialize>(&self, value: &T) {
        if let Ok(text) = serde_json::to_string_pretty(value) {
            println!("{text}");
        }
    }
}
