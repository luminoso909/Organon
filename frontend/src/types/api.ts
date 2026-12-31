export interface GeneralSettings {
  data_root?: string;
  courses_dir: string;
  kb_dir: string;
  library_dir?: string;
  questions_dir: string;
  notes_dir?: string;
  private_dir?: string;
  archives_dir?: string;
  onboarding_completed?: boolean;
}

export interface ArchivedCourseItem {
  filename: string;
  size_bytes: number;
  course_id: string;
  slug: string;
  title: string;
  brief: string;
  difficulty: string;
  tags: string[];
  chapter_count: number;
  question_count: number;
  archived_at: string;
}

export interface RAGSettings {
  top_k: number;
  chapter_top_k: number;
  question_top_k: number;
  chat_top_k: number;
  auto_refresh_before_generation: boolean;
  enable_doc_diversity: boolean;
  mineru_enabled: boolean;
  mineru_command: string;
}

export interface ProfileSettings {
  display_name: string;
  email: string;
  avatar_filename: string;
}

export interface ThemeSeedColors {
  background: string;
  foreground: string;
  accent: string;
}

export type ThemeMode = "light" | "dark" | "system";
export type FontTheme = "modern-sans" | "editorial-serif" | "academic-mix" | "mono-focus";

export interface AppearanceSettings {
  mode: ThemeMode;
  preset_id: string;
  light: ThemeSeedColors;
  dark: ThemeSeedColors;
  markdown_tinted: boolean;
  ui_scale: number;
  content_width_pct: number;
  font_size_ui: number;
  font_size_reading: number;
  font_size_terminal: number;
  font_theme: FontTheme;
  code_theme_light: string;
  code_theme_dark: string;
  empty_tagline?: string;
  desktop_pet_enabled: boolean;
}

export interface APIProviderConfig {
  id: string;
  name: string;
  kind: "openai-compatible" | "anthropic" | "ollama";
  base_url: string;
  api_key_env: string;
  models: string[];
  context_length?: number;
  enabled: boolean;
}

export interface EmbeddingConfig {
  provider: "ollama" | "openai-compatible" | "disabled";
  base_url: string;
  model: string;
  api_key_env: string;
}

export type CLICommand = string;
export type CLIExecutionMode = "headless" | "terminal";
export type EngineKind = "api" | "cli";

export interface RegisteredCLIAgent {
  id: string;
  name: string;
  command: string;
  path: string;
  version: string;
  invocation_style: string;
  prompt_args: string[];
  verified: boolean;
  verified_ok: boolean | null;
  verify_output: string;
  auto_discovered: boolean;
}

export interface TaskModelBindings {
  active_engine: EngineKind;
  active_provider_id: string;
  active_model: string;
  active_cli: CLICommand;
  cli_execution_mode: CLIExecutionMode;
  use_role_overrides: boolean;
  chat_override_api: boolean;

  chat_provider_id: string;
  chat_model: string;
  practice_override_api?: boolean;
  practice_provider_id?: string;
  practice_model?: string;
  pet_enabled?: boolean;
  pet_provider_id?: string;
  pet_model?: string;
  outline_provider_id: string;
  outline_model: string;
  chapter_provider_id: string;
  chapter_model: string;
  prefer_cli_for_heavy_tasks: boolean;
  preferred_cli: CLICommand;
}

export interface WebSearchConfig {
  enabled: boolean;
  provider: "duckduckgo" | "tavily" | "brave";
  api_key_env: string;
}

export interface TerminalShortcut {
  id: string;
  label: string;
  command: string;
  notes: string;
  verified: boolean;
  last_test_ok: boolean | null;
  last_test_output: string;
}

export interface ModelsSettings {
  providers: APIProviderConfig[];
  embedding: EmbeddingConfig;
  bindings: TaskModelBindings;
  web_search: WebSearchConfig;
  registered_cli_agents: RegisteredCLIAgent[];
  terminal_shortcuts: TerminalShortcut[];
}

export interface AppSettings {
  general: GeneralSettings;
  profile: ProfileSettings;
  appearance: AppearanceSettings;
  models: ModelsSettings;
  rag?: RAGSettings;
}

export interface CLIStatusItem {
  name: string;
  command: string;
  available: boolean;
  path: string | null;
}

export interface ProviderRuntimeStatus {
  id: string;
  api_key_env: string;
  api_key_configured: boolean;
  key_source: "direct" | "env" | "none";
  masked_key: string;
}

export interface SettingsResponse {
  settings: AppSettings;
  cli_agents: CLIStatusItem[];
  provider_status: ProviderRuntimeStatus[];
  vec_available: boolean;
  mineru_available?: boolean;
  legacy_data_dir?: string | null;
  requires_restart?: boolean;
}

export interface AboutResponse {
  name: string;
  version: string;
  description: string;
  license?: string;
  python_version: string;
  vec_available: boolean;
  dependencies?: Record<string, string>;
  update_channel: string;
}

export interface LibraryFolder {
  id: string;
  name: string;
  path: string;
  exists: boolean;
  item_count: number;
  created_at: string;
}

export interface LibraryItem {
  id: string;
  folder_id: string;
  file_path: string;
  display_name: string;
  original_name: string;
  file_ext: string;
  size_bytes: number;
  mtime: number;
  exists: boolean;
  created_at: string;
}

export interface LibraryState {
  library_dir: string;
  folders: LibraryFolder[];
  items: LibraryItem[];
}

// Knowledge Base
export interface KBCategory {
  id: string;
  name: string;
  description: string;
  doc_count: number;
  created_at: string;
  updated_at: string;
}

export interface TOCItem {
  level: number;
  title: string;
  page: number;
}

export interface SourceDocument {
  id: string;
  title: string;
  local_path?: string;
  folder_exists?: boolean;
  file_ext?: string;
  parser_type: string;
  status: string;
  toc: TOCItem[];
  page_count: number;
  chunk_count: number;
  embedding_model: string;
  embedding_dim: number;
  category_id: string | null;
  category_name: string | null;
  created_at: string;
}

export interface KBSearchHit {
  chunk_id: string;
  doc_id: string;
  doc_title: string;
  category_id: string | null;
  category_name: string;
  page_start: number;
  page_end: number;
  heading_path: string;
  content: string;
  score: number;
  match_source: "hybrid" | "fts" | "vec";
}

// Courses, Chapters & Blocks
export type ChapterStatus = "planned" | "generating" | "ready";
export type BlockType = "markdown" | "code" | "interactive";
export type CourseDifficulty = "beginner" | "intermediate" | "research";

export interface ChapterBlock {
  id: string;
  chapter_id: string;
  course_id?: string;
  chapter_title?: string;
  ord: number;
  block_type: BlockType;
  short_title: string;
  summary: string;
  content: string;
  meta: Record<string, unknown>;
  updated_at: string;
}

export interface ChapterInteractiveItem {
  block_id: string;
  chapter_id: string;
  short_title: string;
  title: string;
  summary: string;
  html_filename: string;
}

export interface ChapterSummary {
  id: string;
  course_id: string;
  chapter_number: number;
  title: string;
  summary_md: string;
  status: ChapterStatus;
  interactive_items?: ChapterInteractiveItem[];
  updated_at: string;
}

export interface ChapterQuizPreset {
  difficulty: QuestionDifficulty;
  count: number;
  question_types: QuestionType[];
  rationale: string;
}

export interface ChapterDetail extends ChapterSummary {
  quiz_preset?: ChapterQuizPreset;
  recommended_block_types?: BlockType[];
  blocks: ChapterBlock[];
}

export interface Course {
  id: string;
  slug: string;
  local_path?: string;
  folder_exists?: boolean;
  title: string;
  brief: string;
  overview_md: string;
  mounted_category_ids: string[];
  tags: string[];
  difficulty: CourseDifficulty;
  settings: Record<string, unknown>;
  outline_status: "draft" | "confirmed";
  outline_protected: boolean;
  chapters: ChapterSummary[];
  html_files: string[];
  created_at: string;
  updated_at: string;
}

// Ideas & Chat
export interface IdeaAnchor {
  chapter_id: string;
  block_id: string;
  exact_quote: string;
  prefix: string;
  suffix: string;
  start_offset: number;
  end_offset: number;
}

export interface IdeaAnnotation {
  id: string;
  course_id: string;
  source_type: "document" | "chat";
  chapter_id: string | null;
  block_id: string | null;
  anchor: IdeaAnchor | null;
  quote_text: string;
  content_md: string;
  created_at: string;
  updated_at: string;
}

export interface ChatReference {
  id: string;
  course_id: string;
  chapter_id: string;
  chapter_title: string;
  block_id: string;
  quote_text: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  references?: ChatReference[];
  created_at: string;
}

export type QuestionDifficulty = "easy" | "medium" | "hard" | "expert";
export type QuestionType =
  | "choice"
  | "calculation"
  | "short_answer"
  | "essay"
  | "interactive"
  | "code"
  | "proof"
  | "feynman"
  | "synthesis"
  | "problem"
  | "creative";

export interface ChoiceOption {
  key: string;
  text: string;
}

export interface ChoiceSubQuestion {
  index: number;
  options: ChoiceOption[];
  correct_options: string[];
  multi?: boolean;
}

export interface ChoiceData {
  options: ChoiceOption[];
  correct_options: string[];
  multi?: boolean;
  sub_questions?: ChoiceSubQuestion[];
}

export interface ProofImageEntry {
  filename: string;
  ocr_latex: string;
  uploaded_at: string;
}

export interface PracticeAIFeedback {
  mode: "score" | "soft" | "essay";
  score?: number;
  max_score?: number;
  is_correct?: boolean;
  summary: string;
  matched_points?: string[];
  missing_points?: string[];
  strengths?: string[];
  weaknesses?: string[];
  truncated?: boolean;
  truncation_notice?: string;
  stale?: boolean;
  updated_at: string;
}

export interface FeynmanTurn {
  round: number;
  user_explanation: string;
  ai_score: number;
  ai_feedback: string;
  ai_followup: string;
  completed: boolean;
  created_at: string;
}

export interface ChoiceSubAnswer {
  selected?: string[];
  checked?: boolean;
  correct?: boolean | null;
}

export interface QuestionPracticeState {
  user_answer?: string;
  choice_selected?: string[];
  choice_checked?: boolean;
  choice_correct?: boolean;
  choice_sub_answers?: Record<string, ChoiceSubAnswer>;
  proof_images?: ProofImageEntry[];
  ai_feedback?: PracticeAIFeedback;
  feynman_turns?: FeynmanTurn[];
  updated_at?: string;
}

export interface ChapterRoundSummary {
  round_number: number;
  count: number;
  difficulties: Record<string, number>;
  question_types: Record<string, number>;
  updated_at: string;
}

export interface QuestionUnitItem {
  id: string;
  course_id: string;
  course_title: string;
  chapter_id: string | null;
  chapter_number: number;
  chapter_title?: string;
  round_number: number;
  question_type: QuestionType;
  title: string;
  difficulty: QuestionDifficulty;
  status: "todo" | "mastered" | "wrong";
  flagged: boolean;
  answer_revealed: boolean;
  knowledge_points: string[];
  extra_meta: Record<string, unknown>;
  blocks: Array<{ type: string; content: string }>;
  review?: Record<string, unknown>;
  local_path: string;
  folder_exists: boolean;
  updated_at: string;
}
