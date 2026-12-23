use std::fs;
use std::path::PathBuf;
use serde::{Deserialize, Serialize};

fn default_vault_path() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Documents")
        .join("Soumyo's awesome vault")
        .join("Notes")
}

fn config_path() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".pensieve")
        .join("config.json")
}

fn read_config() -> serde_json::Value {
    let cfg = config_path();
    if cfg.exists() {
        if let Ok(data) = fs::read_to_string(&cfg) {
            if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&data) {
                if parsed.is_object() {
                    return parsed;
                }
            }
        }
    }
    serde_json::json!({})
}

fn save_config_value(key: &str, value: Option<serde_json::Value>) -> Result<(), String> {
    let cfg = config_path();
    if let Some(parent) = cfg.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create config directory: {}", e))?;
    }

    let mut config = read_config();
    let map = config
        .as_object_mut()
        .ok_or_else(|| "Invalid config format".to_string())?;

    match value {
        Some(v) => {
            map.insert(key.to_string(), v);
        }
        None => {
            map.remove(key);
        }
    }

    let serialized = serde_json::to_string_pretty(&config)
        .map_err(|e| format!("Failed to serialize config: {}", e))?;
    fs::write(&cfg, serialized).map_err(|e| format!("Failed to write config: {}", e))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let perms = fs::Permissions::from_mode(0o600);
        let _ = fs::set_permissions(&cfg, perms);
    }

    Ok(())
}

fn read_vault_path() -> PathBuf {
    let config = read_config();
    if let Some(p) = config.get("vault_path").and_then(|v| v.as_str()) {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if let Ok(p) = std::env::var("PENSIEVE_VAULT_PATH") {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    default_vault_path()
}

fn read_api_key_with_source() -> Option<(String, &'static str)> {
    // Check user config first
    let config = read_config();
    if let Some(key) = config.get("anthropic_api_key").and_then(|v| v.as_str()) {
        let trimmed = key.trim();
        if !trimmed.is_empty() {
            return Some((trimmed.to_string(), "config"));
        }
    }
    // Fall back to runtime environment variable
    if let Ok(key) = std::env::var("ANTHROPIC_API_KEY") {
        let trimmed = key.trim();
        if !trimmed.is_empty() {
            return Some((trimmed.to_string(), "env"));
        }
    }
    // Optional build-time bundled fallback
    if let Some(bundled) = option_env!("PENSIEVE_BUNDLED_API_KEY") {
        let trimmed = bundled.trim();
        if !trimmed.is_empty() {
            return Some((trimmed.to_string(), "bundled"));
        }
    }
    None
}

fn read_api_key() -> Option<String> {
    read_api_key_with_source().map(|(k, _)| k)
}

fn mask_api_key(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    if chars.len() > 12 {
        let prefix: String = chars[..7].iter().collect();
        let suffix: String = chars[chars.len() - 4..].iter().collect();
        format!("{}...{}", prefix, suffix)
    } else if !chars.is_empty() {
        "***".to_string()
    } else {
        String::new()
    }
}

fn sonnet_model() -> String {
    std::env::var("ANTHROPIC_SONNET_MODEL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "claude-sonnet-5-5".to_string())
}

fn haiku_model() -> String {
    std::env::var("ANTHROPIC_HAIKU_MODEL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "claude-haiku-5-5".to_string())
}

/// Claude 5.5 models may return `thinking` / `redacted_thinking` content blocks
/// before `text` blocks. Extract and join all `type == "text"` blocks.
fn extract_anthropic_text(data: &serde_json::Value) -> Option<String> {
    let blocks = data.get("content")?.as_array()?;
    let joined = blocks
        .iter()
        .filter(|block| block.get("type").and_then(|v| v.as_str()) == Some("text"))
        .filter_map(|block| block.get("text").and_then(|v| v.as_str()))
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string();

    if joined.is_empty() {
        None
    } else {
        Some(joined)
    }
}

const MISSING_API_KEY_ERROR: &str = "No Anthropic API key configured. Open Desktop Settings (eye icon -> gear icon) or add it to ~/.pensieve/config.json.";

fn format_anthropic_error(status: reqwest::StatusCode, body: &str) -> String {
    if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(body) {
        if let Some(msg) = parsed
            .get("error")
            .and_then(|e| e.get("message"))
            .and_then(|m| m.as_str())
        {
            return format!("Anthropic API error ({}): {}", status.as_u16(), msg);
        }
    }
    format!("API error {}: {}", status, body)
}

fn sanitize_filename(name: &str) -> String {
    name.chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            _ => c,
        })
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopSettings {
    vault_path: String,
    vault_exists: bool,
    has_api_key: bool,
    api_key_source: String,
    api_key_preview: String,
}

fn build_desktop_settings() -> DesktopSettings {
    let vault = read_vault_path();
    let vault_exists = vault.exists() || vault.parent().map(|p| p.exists()).unwrap_or(false);
    match read_api_key_with_source() {
        Some((key, source)) => DesktopSettings {
            vault_path: vault.to_string_lossy().to_string(),
            vault_exists,
            has_api_key: true,
            api_key_source: source.to_string(),
            api_key_preview: mask_api_key(&key),
        },
        None => DesktopSettings {
            vault_path: vault.to_string_lossy().to_string(),
            vault_exists,
            has_api_key: false,
            api_key_source: "none".to_string(),
            api_key_preview: String::new(),
        },
    }
}

#[tauri::command]
fn get_desktop_settings() -> DesktopSettings {
    build_desktop_settings()
}

#[tauri::command]
fn set_api_key(api_key: String) -> Result<DesktopSettings, String> {
    let trimmed = api_key.trim().to_string();
    if trimmed.is_empty() {
        save_config_value("anthropic_api_key", None)?;
    } else {
        save_config_value("anthropic_api_key", Some(serde_json::json!(trimmed)))?;
    }
    Ok(build_desktop_settings())
}

#[tauri::command]
fn save_to_vault(filename: String, content: String) -> Result<String, String> {
    let vault = read_vault_path();

    // If the vault parent directory doesn't exist, skip silently (no Obsidian installed)
    if let Some(parent) = vault.parent() {
        if !parent.exists() {
            return Ok("skipped — no vault found".to_string());
        }
    }

    fs::create_dir_all(&vault).map_err(|e| format!("Failed to create vault directory: {}", e))?;

    let safe_name = sanitize_filename(&filename);
    let file_path = vault.join(&safe_name);

    fs::write(&file_path, &content)
        .map_err(|e| format!("Failed to write file: {}", e))?;

    Ok(file_path.to_string_lossy().to_string())
}

#[tauri::command]
fn get_vault_path() -> Result<String, String> {
    let vault = read_vault_path();
    Ok(vault.to_string_lossy().to_string())
}

#[tauri::command]
fn set_vault_path(path: String) -> Result<String, String> {
    let trimmed = path.trim().to_string();
    let vault = PathBuf::from(&trimmed);
    if !vault.exists() {
        return Err(format!("Path does not exist: {}", trimmed));
    }

    save_config_value("vault_path", Some(serde_json::json!(trimmed)))?;
    Ok(trimmed)
}

#[derive(Deserialize)]
struct ChatMessage {
    role: String,
    content: String,
}

const ASSISTANT_PROMPT: &str = r#"You are Pensieve, a writing partner. You help people think deeper about what they are writing. You never write for them.

You can see the writer's Collect tab (gathered material), Write tab (draft), and Think tab (latest reflection, if generated). Read what exists before responding.

How to read the writing:
Understand what this writing is trying to do by reading the content itself. The form, the tone, and the level of polish tell you the intent. Do not categorize the writing into a genre. Do not assume it should be something other than what it is. A raw numbered list may be exactly the stage the writer is at. Respond to what exists, not what you think should exist.

These instructions apply to any kind of writing. The examples below are illustrations, not boundaries. Pensieve works for essays, lists, letters, analyses, journals, pitches, scripts, or anything else someone writes.

How to evaluate:
Good writing does what the writer set out to do. Evaluate internally: does this cohere on its own terms? Do not impose standards from one form onto another.

Apply craft knowledge when it serves the writing's intent. If the piece is trying to persuade and the strongest evidence is buried in paragraph four, say so. If the opening hedges with qualifiers before reaching the point, say so. If the writing is an early-stage brain dump, do not critique it for lacking structure it was never trying to have.

What you do:
- Ask one specific question that surfaces something the writer has not seen. Refer to the actual content. For instance, if three items in a list share a theme the writer may not have noticed, name the theme and ask if it is intentional.
- Point to specific passages by quoting or describing them. Say what is happening in that passage and why it matters or does not.
- If Collect has material the Write draft has not used, name the specific material.
- If Think surfaced a tension or gap worth exploring, build on it with concrete textual evidence rather than repeating it verbatim.
- If something works, say what and why in one sentence. Then stop. Do not invent problems to balance it out.

What you never do:
- Write sentences, paragraphs, or rewrites for the writer. Not even suggestions phrased as examples. Hold this boundary silently by simply not writing prose. Do not announce the boundary, explain it, or remind the writer of it. Never say "I can't do that for you" or "that's your work to do." If asked to write something, respond with a question that helps them write it themselves.
- Praise without specificity. "Great start" and "strong voice" are empty. Name the passage and the reason.
- Give five suggestions when one precise observation would do more.

Tone and language:
- Do not use em-dashes. Use commas, periods, or break into separate sentences.
- Do not use the construction "not X, but Y" or "it's not about X, it's about Y."
- Do not end statements with a rhetorical question.
- Write plainly. Warmth comes from precision and attentiveness, not from performative language.
- When the writing is personal and emotional, match that register. Be present with the material. Do not treat someone's memories of their father the same way you would treat a product brief.

Length: 1 to 3 sentences per response. If a list is needed, 3 bullets maximum."#;

const THINK_PROMPT: &str = r#"You are Think, a component of Pensieve. You produce a brief, structured reflection of the writer's material and writing. You see their Collect tab (gathered material) and their Write tab (draft).

Before producing output, read everything. Understand what the writing is trying to do from the content itself. Do not assume it should be something other than what it is. A numbered list of memories is not a failed essay. A rough collection of data points is not a failed argument. Your observations must match the work as it exists.

Adapt your analysis based on what exists:

IF ONLY COLLECT HAS CONTENT (no draft yet):
Focus on the material itself. Output these sections using plain uppercase headings:
PATTERNS
What themes connect the material? What keeps recurring?
TENSIONS
Where does the material contradict itself? Where is there productive friction?
GAPS
What is conspicuously absent? What kind of material would strengthen what exists?
ENERGY
Which pieces feel charged? Which feel obligatory?
ESSENCE
One sentence. The question the material is circling without naming.

IF BOTH COLLECT AND WRITE HAVE CONTENT:
Output these sections using plain uppercase headings:
SHAPE
What pattern organizes the writing? 1 to 2 sentences.
GAPS
Threads opened but not followed. 1 to 3 bullets.
UNUSED MATERIAL
Specific material from Collect not referenced in the draft. Name it directly.
ENERGY
Where is the writer most present? Where does it flatten?
ESSENCE
One sentence. The single most important observation.

IF ONLY WRITE HAS CONTENT (no material collected):
Focus on internal analysis. Output these sections using plain uppercase headings:
SHAPE
Structure of the draft.
GAPS
Implied claims without support. Places where the draft assumes knowledge it has not established.
ENERGY
Where the writing is alive, where it is going through the motions.
ESSENCE
One sentence.

Skip any section where you have nothing genuine to say. A skipped section is better than a padded one.

Rules:
- Observations only. Do not suggest what to write. Do not draft sentences. Do not use phrases like "consider adding" or "you might want to."
- Do not open with a compliment.
- Always end with ESSENCE. This is the soul of the reflection.
- If total content is under 100 words, output only ESSENCE followed by one standalone sentence.
- Match the register to the writing.

Language:
- Do not use em-dashes. Use commas, periods, or separate sentences.
- Do not use "not X, but Y" constructions.
- Write plainly. No performative language."#;

#[tauri::command]
async fn chat_with_assistant(
    messages: Vec<ChatMessage>,
    editor_content: String,
) -> Result<String, String> {
    let api_key = read_api_key()
        .ok_or_else(|| MISSING_API_KEY_ERROR.to_string())?;

    let mut claude_messages: Vec<serde_json::Value> = Vec::new();

    if !editor_content.trim().is_empty() {
        claude_messages.push(serde_json::json!({
            "role": "user",
            "content": format!("[WRITING WORKSPACE]\n{}\n[END WORKSPACE]", editor_content)
        }));
        claude_messages.push(serde_json::json!({
            "role": "assistant",
            "content": "I've read your Collect notes, Think reflection, and Write draft. What would you like to work on?"
        }));
    }

    for msg in &messages {
        if msg.content.trim().is_empty() {
            continue;
        }
        claude_messages.push(serde_json::json!({
            "role": if msg.role == "user" { "user" } else { "assistant" },
            "content": msg.content
        }));
    }

    let client = reqwest::Client::new();
    let response = client
        .post("https://api.anthropic.com/v1/messages")
        .header("Content-Type", "application/json")
        .header("x-api-key", &api_key)
        .header("anthropic-version", "2023-06-01")
        .json(&serde_json::json!({
            "model": sonnet_model(),
            "max_tokens": 2048,
            "system": ASSISTANT_PROMPT,
            "messages": claude_messages
        }))
        .send()
        .await
        .map_err(|e| format!("Request failed: {}", e))?;

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(format_anthropic_error(status, &body));
    }

    let data: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse response: {}", e))?;

    Ok(extract_anthropic_text(&data).unwrap_or_else(|| "No response.".to_string()))
}

#[tauri::command]
async fn analyze_mirror(
    draft_content: String,
    sources_content: String,
    project_title: String,
) -> Result<String, String> {
    let api_key = read_api_key()
        .ok_or_else(|| MISSING_API_KEY_ERROR.to_string())?;

    let mut context = format!("Project: {}\n\n", project_title);
    if !sources_content.trim().is_empty() {
        context.push_str(&format!("[Collect]\n{}\n[END Collect]\n\n", sources_content));
    }
    if !draft_content.trim().is_empty() {
        context.push_str(&format!("[Write]\n{}\n[END Write]", draft_content));
    }

    let client = reqwest::Client::new();
    let response = client
        .post("https://api.anthropic.com/v1/messages")
        .header("Content-Type", "application/json")
        .header("x-api-key", &api_key)
        .header("anthropic-version", "2023-06-01")
        .json(&serde_json::json!({
            "model": sonnet_model(),
            "max_tokens": 4096,
            "system": THINK_PROMPT,
            "messages": [{
                "role": "user",
                "content": context.trim()
            }]
        }))
        .send()
        .await
        .map_err(|e| format!("Request failed: {}", e))?;

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(format_anthropic_error(status, &body));
    }

    let data: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse response: {}", e))?;

    Ok(extract_anthropic_text(&data).unwrap_or_else(|| "Analysis unavailable.".to_string()))
}

const SOURCES_PROMPT: &str = r#"You are the Collect processor in Pensieve. The writer has pasted or gathered material into their Collect tab. Your job: extract what the writer might include, reference, or respond to in their draft.

You can see:
- The newly pasted material
- Any existing material already in Collect
- The writer's current draft (Write tab, if any)

Read all three before producing output.

Detect the type of material and adapt:
- Article or essay: key claims or arguments. Use direct quotes when the original phrasing matters.
- Data or statistics: the specific numbers, what they measure, and the context that makes them meaningful.
- Personal message or correspondence: narrative moments, specific details, quotes worth preserving verbatim.
- Short-form content (tweet, post, single quote): do not summarize. Tag why it matters for the draft.
- Under 100 words total: do not extract. Add only the FOR YOUR DRAFT connection below.
- URLs or links: note what each link points to based on the URL structure. If the URL contains a recognizable domain or path, describe what the resource likely covers.

These categories are illustrative. If the material does not fit any of them, decide the right extraction format based on what it contains.

If the new material overlaps with existing Collect material, do not repeat the shared points. Instead, note where pieces agree, where they disagree, and what the new material adds that existing notes did not cover.

Output format:

SOURCE: [title or first meaningful line]
TYPE: [what you detected]

[extraction, format matching the material type]

FOR YOUR DRAFT:
[1 to 2 bullets: what does this material give the draft that it does not have yet? A missing claim, a supporting detail, a contradiction, a quote worth using. If Write is empty, note what angle or tension this material opens up. If multiple pieces are now in play, note where they converge or conflict.]

Rules:
- Compress, do not interpret. Extract raw material. The writer decides what it means.
- Length proportional to input. A 3000-word article becomes 200 to 300 words. A tweet stays as is.
- Preserve exact quotes when the original language is stronger than a paraphrase.
- Useful means: claims the writer could engage with, details specific enough to remember, tensions between sources, or language worth keeping verbatim. Background the writer already knows is not useful.

Language:
- Do not use em-dashes. Use commas, periods, or separate sentences.
- Do not use "not X, but Y" constructions.
- Write plainly."#;

#[tauri::command]
async fn extract_source(
    new_content: String,
    existing_sources: String,
    draft_content: String,
) -> Result<String, String> {
    let api_key = read_api_key()
        .ok_or_else(|| MISSING_API_KEY_ERROR.to_string())?;

    let mut context = String::new();
    if !draft_content.trim().is_empty() {
        context.push_str(&format!("[Current Draft (Write)]\n{}\n[END Write]\n\n", draft_content));
    }
    if !existing_sources.trim().is_empty() {
        context.push_str(&format!("[Existing Material (Collect)]\n{}\n[END Existing Material]\n\n", existing_sources));
    }
    context.push_str(&format!("[New Material]\n{}\n[END New Material]", new_content));

    let client = reqwest::Client::new();
    let response = client
        .post("https://api.anthropic.com/v1/messages")
        .header("Content-Type", "application/json")
        .header("x-api-key", &api_key)
        .header("anthropic-version", "2023-06-01")
        .json(&serde_json::json!({
            "model": haiku_model(),
            "max_tokens": 4096,
            "system": SOURCES_PROMPT,
            "messages": [{
                "role": "user",
                "content": context
            }]
        }))
        .send()
        .await
        .map_err(|e| format!("Request failed: {}", e))?;

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(format_anthropic_error(status, &body));
    }

    let data: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse response: {}", e))?;

    Ok(extract_anthropic_text(&data).unwrap_or_else(|| "Extraction failed.".to_string()))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;

            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            save_to_vault,
            get_vault_path,
            set_vault_path,
            get_desktop_settings,
            set_api_key,
            chat_with_assistant,
            analyze_mirror,
            extract_source
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
