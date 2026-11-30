@tool
extends RefCounted
## Core export logic. Nothing in the destination is replaced until a complete
## export has passed validation in a sibling staging directory.

const ADDON_ROOT := "res://addons/godot_mini_game/"
const TEMPLATES  := "res://addons/godot_mini_game/templates/"
const ENGINE_DIR := "res://addons/godot_mini_game/engine/"
const TemplateBundle = preload("res://addons/godot_mini_game/core/template_bundle.gd")
const OutputGuard = preload("res://addons/godot_mini_game/core/output_guard.gd")
const OUTPUT_MANIFEST: String = OutputGuard.OWNERSHIP_FILE
const PUBLISH_JOURNAL := "journal.json"
const PUBLISH_JOURNAL_SCHEMA_VERSION := 1

const SUPPORTED_PLATFORMS: PackedStringArray = ["wechat", "douyin", "tiktok"]
const SUPPORTED_ORIENTATIONS: PackedStringArray = ["portrait", "landscape"]
const PLATFORM_CONTRACTS := {
	"wechat": {
		"display_name": "微信小游戏",
		"runtime_type": "native",
		"api_namespace": "wx",
		"subpackage_field": "subpackages",
		"requires_private_config": true,
		"forbids_javascript_eval": false,
	},
	"douyin": {
		"display_name": "抖音小游戏",
		"runtime_type": "native",
		"api_namespace": "tt",
		"subpackage_field": "subPackages",
		"requires_private_config": false,
		"forbids_javascript_eval": false,
	},
	"tiktok": {
		"display_name": "TikTok Mini Game",
		"runtime_type": "native",
		"api_namespace": "TTMinis.game",
		"subpackage_field": "subpackages",
		"requires_private_config": false,
		"forbids_javascript_eval": true,
	},
}
const COMMON_TEMPLATE_MAPPINGS := {
	"adapter.js": "adapter.js",
	"audio/demo-tone.wav": "audio/demo-tone.wav",
	"fetch.js": "fetch.js",
	"js/libs/sdk.js": "js/libs/sdk.js",
	"js/image_loader.js": "js/image_loader.js",
	"js/loader.js": "js/loader.js",
	"js/platform_runtime.js": "js/platform_runtime.js",
	"js/worker/position_reporting.js": "js/worker/position_reporting.js",
}

## File / directory names this exporter owns inside the user's output dir.
## A validated staged copy replaces these transactionally; anything else in
## the destination (e.g. user-kept files) is left alone.
const MANAGED_FILES: PackedStringArray = [
	"adapter.js", "fetch.js", "game.js", "game.json",
	"project.config.json", "project.private.config.json",
	OUTPUT_MANIFEST,
]
const MANAGED_DIRS: PackedStringArray = ["audio", "engine", "images", "js", "subpacks"]

var log_callback: Callable
## Upper bound for the separate Godot resource-pack process, in seconds.
var pack_timeout_seconds: float = 600.0
var pack_log_directory := "user://godot-mini-game-export-logs"
var last_pack_log_path := ""
var _export_in_progress := false
var _pack_in_progress := false
var _active_pack_pid := -1
var _cancel_requested := false
var _pack_stop_result: Error = OK
var _preserve_failed_stage := false
var _publish_recovery_required := false
var _staged_artifacts: Dictionary = {}
static var _eval_import_regex: RegEx


func cancel_export() -> void:
	# Only the process started by this exporter instance can be cancelled.
	if _active_pack_pid > 0:
		_cancel_requested = true
		# Dock teardown may be the last frame; stopping cannot rely on the
		# SceneTree timer resuming after the editor/plugin has been closed.
		_pack_stop_result = _stop_pack_process(ERR_SKIP)


# ─── Template store ────────────────────────────────────────────────

static func get_godot_version_key() -> String:
	return _editor_version_string()


static func get_godot_legacy_version_key() -> String:
	var v := Engine.get_version_info()
	return "%d.%d" % [v.major, v.minor]


static func get_template_store_dir() -> String:
	return _template_store_root_dir().path_join(get_godot_version_key())


static func _template_store_root_dir() -> String:
	return OS.get_config_dir().path_join("godot_mini_game/templates/v1")


static func _template_store_destination(
	store_root: String,
	version: String,
	commit: String,
	emscripten_version: String,
	profile: String,
	target: String,
	bridge_abi: int,
	revision: int,
) -> String:
	var version_key := TemplateBundle.normalize_version(version)
	var commit_key := TemplateBundle.normalize_commit(commit)
	var emscripten_key := TemplateBundle.normalize_emscripten_version(
		emscripten_version)
	if (
		store_root.is_empty()
		or version_key.is_empty()
		or commit_key.length() != 40
		or emscripten_key.is_empty()
		or profile != TemplateBundle.PROFILE
		or target != TemplateBundle.TARGET
		or bridge_abi < 1
		or revision < 1
	):
		return ""
	return store_root.simplify_path().path_join(version_key).path_join(
		commit_key).path_join("emsdk-%s" % emscripten_key).path_join(
		profile).path_join(target).path_join("abi-%d" % bridge_abi).path_join(
		"r%d" % revision)


static func get_template_store_dirs() -> PackedStringArray:
	var dirs := PackedStringArray()
	for candidate in _versioned_store_candidates():
		dirs.append(str(candidate.root))
	for legacy in _legacy_template_store_dirs():
		if not dirs.has(legacy):
			dirs.append(legacy)
	return dirs


static func _versioned_store_candidates(version_root_override: String = "") -> Array:
	var candidates: Array = []
	var version_root := (
		get_template_store_dir()
		if version_root_override.is_empty()
		else version_root_override.simplify_path()
	)
	if not DirAccess.dir_exists_absolute(version_root):
		return candidates
	for commit_dir in DirAccess.get_directories_at(version_root):
		var normalized_commit := TemplateBundle.normalize_commit(commit_dir)
		if normalized_commit.length() != 40 or commit_dir != normalized_commit:
			continue
		var commit_root := version_root.path_join(commit_dir)
		for emsdk_dir in DirAccess.get_directories_at(commit_root):
			if not emsdk_dir.begins_with("emsdk-"):
				continue
			var emscripten_version := TemplateBundle.normalize_emscripten_version(
				emsdk_dir.trim_prefix("emsdk-"))
			if emscripten_version.is_empty() or emsdk_dir != "emsdk-" + emscripten_version:
				continue
			var release_root := commit_root.path_join(emsdk_dir).path_join(
				TemplateBundle.PROFILE).path_join(TemplateBundle.TARGET).path_join(
				"abi-%d" % TemplateBundle.BRIDGE_ABI)
			if not DirAccess.dir_exists_absolute(release_root):
				continue
			for revision_dir in DirAccess.get_directories_at(release_root):
				if not revision_dir.begins_with("r"):
					continue
				var revision_text := revision_dir.trim_prefix("r")
				if (
					not revision_text.is_valid_int()
					or int(revision_text) < 1
					or revision_dir != "r%d" % int(revision_text)
				):
					continue
				candidates.append({
					"source": "store",
					"root": release_root.path_join(revision_dir),
					"priority": 1000000 + mini(int(revision_text), 999999),
					"godot_commit": normalized_commit,
					"emscripten_version": emscripten_version,
					"bridge_abi": TemplateBundle.BRIDGE_ABI,
					"revision": int(revision_text),
				})
	return candidates


static func _legacy_template_store_dirs() -> PackedStringArray:
	var root := OS.get_config_dir().path_join("godot_mini_game/templates")
	var dirs := PackedStringArray([root.path_join(get_godot_version_key())])
	var major_minor := root.path_join(get_godot_legacy_version_key())
	if major_minor != dirs[0]:
		dirs.append(major_minor)
	return dirs


static func get_template_status() -> Dictionary:
	var editor_version := get_godot_version_key()
	var editor_commit := _editor_commit_string()
	var result := {
		"source": "none",
		"has_js": false,
		"has_wasm": false,
		"ready": false,
		"editor_version": editor_version,
		"editor_commit": editor_commit,
		"template_version": "",
		"template_commit": "",
		"emscripten_version": "",
		"bridge_abi": 0,
		"profile": "",
		"target": "",
		"template_revision": 0,
		"version_match": false,
		"commit_verified": false,
		"error": "No compatible engine template bundle was found",
	}

	var bundle = _select_template_bundle(
		_template_candidates(), editor_version, editor_commit)
	if bundle:
		result.source = bundle.source
		result.has_js = true
		result.has_wasm = true
		result.ready = true
		result.template_version = bundle.godot_version
		result.template_commit = bundle.godot_commit
		result.emscripten_version = bundle.emscripten_version
		result.bridge_abi = int(bundle.manifest.get("bridgeAbi", 0))
		result.profile = str(bundle.manifest.get("profile", ""))
		result.target = str(bundle.manifest.get("target", ""))
		result.template_revision = int(bundle.manifest.get("revision", 0))
		result.version_match = bundle.godot_version == editor_version
		result.commit_verified = bundle.commit_verified
		result.error = ""
		return result

	return result


static func _template_candidates() -> Array:
	var candidates: Array = [
		{
			"source": "addon",
			"root": ADDON_ROOT,
			"priority": 2000000000,
		},
	]
	candidates.append_array(_versioned_store_candidates())
	candidates.append(
		{
			"source": "bundled",
			"root": ENGINE_DIR,
			"priority": 500000,
		}
	)
	var legacy_priority := 400000
	for legacy in _legacy_template_store_dirs():
		candidates.append({
			"source": "store_legacy",
			"root": legacy,
			"priority": legacy_priority,
		})
		legacy_priority -= 1
	return candidates


static func _select_template_bundle(
	candidates: Array,
	editor_version: String,
	editor_commit: String = "",
):
	return TemplateBundle.select(candidates, editor_version, editor_commit)


## Imports a mini-game compatible engine template zip into the per-version
## template store. The destination directory is keyed by the ZIP's *own*
## version.txt when present, so users can install a 4.6 template from a 4.3
## editor without it being misfiled under `templates/4.3/`.
func import_template_zip(zip_path: String) -> Error:
	return _import_template_zip_to_store(zip_path, _template_store_root_dir())


## The explicit store root keeps import transaction tests isolated from the
## user's real Godot configuration directory.
func _import_template_zip_to_store(zip_path: String, store_root: String) -> Error:
	if store_root.is_empty():
		return ERR_INVALID_PARAMETER
	var reader := ZIPReader.new()
	if reader.open(zip_path) != OK:
		_log("[color=red]无法打开 ZIP: %s[/color]" % zip_path)
		return ERR_CANT_OPEN

	var archive_files := reader.get_files()
	var manifest_entry := ""
	var found_js := ""
	var found_wasm_br := ""
	var found_version_file := ""
	var found_copyright_file := ""
	var incoming_manifest: Dictionary = {}
	var zip_version := ""
	var zip_commit := ""
	var zip_emscripten_version := ""

	for entry in archive_files:
		if entry.get_file() == TemplateBundle.MANIFEST_FILE:
			manifest_entry = entry
			break
	if manifest_entry.is_empty():
		reader.close()
		_log("[color=red]模板 ZIP 必须包含 template.json；v0.2 不再接受无法验证来源的旧模板[/color]")
		return ERR_INVALID_DATA

	if not manifest_entry.is_empty():
		var manifest_text := reader.read_file(manifest_entry).get_string_from_utf8()
		var parsed: Variant = JSON.parse_string(manifest_text)
		if not parsed is Dictionary:
			reader.close()
			_log("[color=red]ZIP 中的 template.json 无效[/color]")
			return ERR_INVALID_DATA
		incoming_manifest = parsed
		var godot_value: Variant = incoming_manifest.get("godot", {})
		if not godot_value is Dictionary:
			reader.close()
			_log("[color=red]模板 template.json 缺少 godot 身份[/color]")
			return ERR_INVALID_DATA
		var godot: Dictionary = godot_value
		zip_version = str(godot.get("version", ""))
		zip_commit = str(godot.get("commit", ""))
		zip_emscripten_version = TemplateBundle.normalize_emscripten_version(
			str(incoming_manifest.get("emscriptenVersion", "")))
		if zip_emscripten_version.is_empty():
			reader.close()
			_log("[color=red]模板 template.json 缺少有效的 emscriptenVersion[/color]")
			return ERR_INVALID_DATA
		var artifacts_value: Variant = incoming_manifest.get("artifacts", {})
		if not artifacts_value is Dictionary:
			reader.close()
			_log("[color=red]模板 template.json 缺少 artifacts[/color]")
			return ERR_INVALID_DATA
		var artifacts: Dictionary = artifacts_value
		var js_value: Variant = artifacts.get("godot.js", {})
		var wasm_value: Variant = artifacts.get("godot.wasm.br", {})
		if not js_value is Dictionary or not wasm_value is Dictionary:
			reader.close()
			_log("[color=red]模板 template.json 必须同时描述 JavaScript 和 WASM[/color]")
			return ERR_INVALID_DATA
		var archive_root := manifest_entry.get_base_dir()
		archive_root = "" if archive_root == "." else archive_root
		found_js = "godot.js" if archive_root.is_empty() else archive_root.path_join("godot.js")
		found_wasm_br = "godot.wasm.br" if archive_root.is_empty() else archive_root.path_join("godot.wasm.br")
		found_version_file = "version.txt" if archive_root.is_empty() else archive_root.path_join("version.txt")
		found_copyright_file = TemplateBundle.COPYRIGHT_FILE if archive_root.is_empty() else archive_root.path_join(TemplateBundle.COPYRIGHT_FILE)
		if (
			not archive_files.has(found_js)
			or not archive_files.has(found_wasm_br)
			or not archive_files.has(found_version_file)
			or not archive_files.has(found_copyright_file)
		):
			reader.close()
			_log("[color=red]template.json 同目录缺少引擎文件、version.txt 或 Godot 版权声明[/color]")
			return ERR_FILE_NOT_FOUND
		var declared_version := TemplateBundle.normalize_version(zip_version)
		var file_version := TemplateBundle.normalize_version(
			reader.read_file(found_version_file).get_string_from_utf8())
		if declared_version.is_empty() or declared_version != file_version:
			reader.close()
			_log("[color=red]template.json 与 version.txt 版本不一致[/color]")
			return ERR_INVALID_DATA

	var version_key := _version_key_from_string(zip_version)
	var editor_key := get_godot_version_key()
	if version_key.is_empty():
		reader.close()
		_log("[color=red]模板未声明有效的精确 Godot 版本[/color]")
		return ERR_INVALID_DATA
	if version_key != editor_key:
		_log("  [color=yellow]⚠ ZIP 版本 (%s) 与当前编辑器 (%s) 不匹配 — 按 ZIP 版本归档，需要切换编辑器版本才能使用[/color]" % [version_key, editor_key])

	var normalized_commit := TemplateBundle.normalize_commit(zip_commit)
	var revision := int(incoming_manifest.get("revision", 0))
	var bridge_abi := int(incoming_manifest.get("bridgeAbi", 0))
	if (
		normalized_commit.length() != 40
		or revision < 1
		or str(incoming_manifest.get("profile", "")) != TemplateBundle.PROFILE
		or str(incoming_manifest.get("target", "")) != TemplateBundle.TARGET
		or bridge_abi != TemplateBundle.BRIDGE_ABI
	):
		reader.close()
		_log("[color=red]template.json 的 commit、profile、target、ABI 或 revision 无效[/color]")
		return ERR_INVALID_DATA
	var store_dir := _template_store_destination(
		store_root,
		version_key,
		normalized_commit,
		zip_emscripten_version,
		str(incoming_manifest.get("profile", "")),
		str(incoming_manifest.get("target", "")),
		bridge_abi,
		revision,
	)
	if store_dir.is_empty():
		reader.close()
		return ERR_INVALID_DATA
	var global_store := ProjectSettings.globalize_path(store_dir) if store_dir.begins_with("res://") else store_dir
	var staging_dir := _make_sibling_temp_path(global_store, "template-import")
	if DirAccess.dir_exists_absolute(staging_dir):
		_rm_rf(staging_dir)
	var mkdir_err := DirAccess.make_dir_recursive_absolute(staging_dir)
	if mkdir_err != OK:
		reader.close()
		_log("[color=red]无法创建模板暂存目录[/color]")
		return mkdir_err

	var js_data := reader.read_file(found_js)
	var js_path := staging_dir.path_join("godot.js")
	var write_err := _write_buffer(js_path, js_data)
	if write_err != OK or js_data.is_empty():
		reader.close()
		_rm_rf(staging_dir)
		_log("[color=red]无法提取有效的 godot.js[/color]")
		return ERR_CANT_CREATE if write_err == OK else write_err
	_log("  提取 godot.js (%d bytes)" % js_data.size())

	var br_data := reader.read_file(found_wasm_br)
	write_err = _write_buffer(staging_dir.path_join("godot.wasm.br"), br_data)
	if write_err != OK or br_data.is_empty():
		reader.close()
		_rm_rf(staging_dir)
		_log("[color=red]无法提取有效的 godot.wasm.br[/color]")
		return ERR_CANT_CREATE if write_err == OK else write_err
	_log("  提取 godot.wasm.br (%.1f MB)" % [br_data.size() / 1048576.0])

	var copyright_data := reader.read_file(found_copyright_file)
	write_err = _write_buffer(
		staging_dir.path_join(TemplateBundle.COPYRIGHT_FILE), copyright_data)
	if write_err != OK or copyright_data.is_empty():
		reader.close()
		_rm_rf(staging_dir)
		_log("[color=red]无法提取有效的 Godot 版权声明[/color]")
		return ERR_CANT_CREATE if write_err == OK else write_err

	reader.close()

	write_err = _write_text(staging_dir.path_join("version.txt"), version_key + "\n")
	if write_err != OK:
		_rm_rf(staging_dir)
		return write_err

	write_err = TemplateBundle.write_manifest(
		staging_dir.path_join(TemplateBundle.MANIFEST_FILE), incoming_manifest)
	if write_err != OK:
		_rm_rf(staging_dir)
		_log("[color=red]无法写入模板 manifest[/color]")
		return write_err

	var imported_bundle = TemplateBundle.load_from_directory(
		"import", staging_dir, version_key, zip_commit)
	if not imported_bundle.valid:
		_rm_rf(staging_dir)
		_log("[color=red]模板完整性校验失败: %s[/color]" % imported_bundle.error)
		return ERR_INVALID_DATA

	var publish_err := _replace_directory_transaction(staging_dir, global_store)
	if publish_err != OK:
		_rm_rf(staging_dir)
		_log("[color=red]无法发布模板: %s[/color]" % error_string(publish_err))
		return publish_err
	_log("[color=green]模板已导入到: %s[/color]" % global_store)
	return OK


## Extracts a normalized version key from strings like "4.6.1-stable" or "4.6.1.stable".
static func _version_key_from_string(s: String) -> String:
	return TemplateBundle.normalize_version(s)


static func _editor_version_string() -> String:
	var v := Engine.get_version_info()
	return "%d.%d.%d.%s" % [v.major, v.minor, v.patch, v.status]


static func _editor_commit_string() -> String:
	var version_info := Engine.get_version_info()
	return str(version_info.get("hash", ""))


# ─── Public entry point ────────────────────────────────────────────

func export_mini_game(
	platform: String,
	appid: String,
	orientation: String,
	preset_name: String,
	output_dir: String,
) -> Error:
	if _export_in_progress or _pack_in_progress:
		return ERR_BUSY
	_export_in_progress = true
	var result := await _export_mini_game_impl(
		platform, appid, orientation, preset_name, output_dir)
	_export_in_progress = false
	return result


func _export_mini_game_impl(
	platform: String,
	appid: String,
	orientation: String,
	preset_name: String,
	output_dir: String,
) -> Error:
	if _active_pack_pid > 0:
		return ERR_BUSY
	_cancel_requested = false
	_pack_stop_result = OK
	_preserve_failed_stage = false
	_staged_artifacts.clear()
	last_pack_log_path = ""
	_log("平台: %s | AppID: %s | 方向: %s" % [platform, appid, orientation])
	_log("输出目录: %s" % output_dir)

	if not SUPPORTED_PLATFORMS.has(platform):
		_log("[color=red]不支持的平台: %s[/color]" % platform)
		return ERR_INVALID_PARAMETER
	if not SUPPORTED_ORIENTATIONS.has(orientation):
		_log("[color=red]不支持的屏幕方向: %s[/color]" % orientation)
		return ERR_INVALID_PARAMETER
	if platform == "tiktok" and appid.strip_edges().is_empty():
		_log("[color=red]TikTok 导出需要填写 Client Key[/color]")
		return ERR_INVALID_PARAMETER
	if not is_finite(pack_timeout_seconds) or pack_timeout_seconds <= 0:
		_log("[color=red]资源导出超时必须是大于 0 的秒数[/color]")
		return ERR_INVALID_PARAMETER

	var output_check := OutputGuard.inspect(
		output_dir,
		ProjectSettings.globalize_path("res://"),
		MANAGED_FILES,
		MANAGED_DIRS,
	)
	if not bool(output_check.get("ok", false)):
		_log("[color=red]输出目录预检失败: %s[/color]" % output_check.get("error", ""))
		return ERR_INVALID_PARAMETER
	var output_path := str(output_check.path)

	var err := _validate_export_preset(preset_name)
	if err != OK:
		return err

	var bundle = _select_template_bundle(
		_template_candidates(), get_godot_version_key(), _editor_commit_string())
	if not bundle:
		_log("[color=red]没有与当前 Godot 版本完全匹配的完整引擎模板束[/color]")
		_log_template_candidate_errors()
		return ERR_FILE_NOT_FOUND

	err = _validate_template_sources(platform)
	if err != OK:
		return err
	_warn_if_template_lacks_js_bridge(bundle.javascript_path)
	_warn_if_no_project_font()

	var staging_dir := _make_sibling_temp_path(output_path, "export-staging")
	err = DirAccess.make_dir_recursive_absolute(staging_dir)
	if err != OK:
		_log("[color=red]无法创建导出暂存目录: %s[/color]" % staging_dir)
		return err

	for sub in ["audio", "engine", "js/libs", "js/worker", "images", "subpacks"]:
		err = DirAccess.make_dir_recursive_absolute(staging_dir.path_join(sub))
		if err != OK:
			_rm_rf(staging_dir)
			return err

	# Step 1-5: Export .pck in a background Godot child process while preparing
	# the validated engine bundle, runtime JS templates, platform configs, and
	# placeholders concurrently in staging.
	_log("步骤 1/7: 导出资源包 (.pck) 并并行装配模板 ...")
	var staging_prep_error := OK
	var run_staging_steps := func() -> Error:
		_log("步骤 2/7: 获取已校验的引擎模板束 ...")
		var step_err := _obtain_engine_files(staging_dir, bundle, platform)
		if step_err != OK:
			return step_err

		_log("步骤 3/7: 复制 JS 运行时模板 ...")
		step_err = _copy_common_templates(staging_dir)
		if step_err != OK:
			return step_err

		_log("步骤 4/7: 生成平台配置 (%s) ..." % platform)
		step_err = _copy_platform_templates(platform, staging_dir, appid, orientation)
		if step_err != OK:
			return step_err

		# Step 5: Create placeholder files for the subpackage structure declared in game.json.
		# Both /engine and /subpacks are listed under the platform-specific subpackage
		# field in game.json. Every root must contain an entry file. TikTok also rejects
		# zero-byte files at upload, so its generated entry contains a harmless comment.
		_log("步骤 5/7: 创建占位文件 ...")
		var subpackage_placeholder := (
			"// Generated subpackage entry.\n" if platform == "tiktok" else "")
		step_err = _write_text_recorded(
			staging_dir, "engine/game.js", subpackage_placeholder)
		if step_err == OK:
			step_err = _write_text_recorded(
				staging_dir, "subpacks/game.js", subpackage_placeholder)
		if step_err == OK:
			step_err = _generate_placeholder_images(staging_dir)
		return step_err

	err = await _export_pck(
		preset_name,
		staging_dir.path_join("engine/godot.zip"),
		func() -> Error:
			staging_prep_error = run_staging_steps.call()
			return staging_prep_error,
	)
	if err != OK:
		if not _preserve_failed_stage:
			_rm_rf(staging_dir)
		else:
			_log("[color=yellow]暂存目录已保留，请确认子进程结束后检查: %s[/color]" % staging_dir)
		if staging_prep_error == OK:
			_log("[color=red]导出 PCK 失败: %s[/color]" % error_string(err))
		return err

	_log("步骤 6/7: 生成产物校验清单 ...")
	err = _write_output_manifest(staging_dir, platform, orientation, bundle)
	# _publish_staging validates the manifest structure, JSON, and platform
	# configuration immediately before taking the lock without re-hashing
	# files whose SHA-256 was just computed in this same staging directory.
	if err != OK:
		_rm_rf(staging_dir)
		_log("[color=red]最终产物校验失败: %s[/color]" % error_string(err))
		return err

	_log("步骤 7/7: 事务发布导出结果 ...")
	err = _publish_staging(
		staging_dir,
		output_path,
		platform,
		str(output_check.get("state_token", "")),
		true,
	)
	if err != OK:
		if not _publish_recovery_required and DirAccess.dir_exists_absolute(staging_dir):
			_rm_rf(staging_dir)
		_log("[color=red]发布失败；请根据上方日志确认原产物或恢复目录: %s[/color]" % error_string(err))
		return err

	_log("[color=green]导出完成！→ %s[/color]" % output_path)
	return OK


## Mini-game hosts expose no system fonts, so a project that never sets its
## own font renders with Godot's built-in fallback (Open Sans: Latin only).
## Chinese, full-width punctuation, symbols such as ★, and emoji then show as
## empty boxes. Fonts can also be set per Control, so this only warns.
static func project_default_font_configured() -> bool:
	if not str(ProjectSettings.get_setting("gui/theme/custom_font", "")).is_empty():
		return true
	var theme_path := str(ProjectSettings.get_setting("gui/theme/custom", ""))
	if theme_path.is_empty() or not ResourceLoader.exists(theme_path):
		return false
	var theme := ResourceLoader.load(theme_path) as Theme
	return theme != null and theme.default_font != null


func _warn_if_no_project_font() -> void:
	if project_default_font_configured():
		return
	_log(
		"  [color=yellow]提示：项目没有设置默认字体。小游戏环境没有系统字体，Godot 内置字体只含拉丁字母，"
		+ "中文、全角标点、★ 等符号和 emoji 会显示为方块。如果游戏里有这些文字，请在"
		+ "「项目设置 → GUI → 主题 → 自定义字体」指定字体文件（建议先裁剪子集），详见使用文档“中文字体”一节。[/color]"
	)


func _validate_export_preset(preset_name: String) -> Error:
	if preset_name.strip_edges().is_empty():
		_log("[color=red]导出预设不能为空[/color]")
		return ERR_INVALID_PARAMETER
	var cfg := ConfigFile.new()
	var err := cfg.load("res://export_presets.cfg")
	if err != OK:
		_log("[color=red]无法读取 export_presets.cfg[/color]")
		return err
	for section in cfg.get_sections():
		if (
			section.begins_with("preset.")
			and str(cfg.get_value(section, "name", "")) == preset_name
		):
			if str(cfg.get_value(section, "platform", "")) != "Web":
				_log("[color=red]预设 \"%s\" 不是 Web 导出预设[/color]" % preset_name)
				return ERR_INVALID_PARAMETER
			return OK
	_log("[color=red]未找到导出预设: %s[/color]" % preset_name)
	return ERR_FILE_NOT_FOUND


## Templates built with javascript_eval=no (4.6.3 r1, 4.7.2 r1) lack Godot's
## JavaScriptBridge, so MiniGameSDK can never reach the host APIs. The game
## itself still runs, so warn loudly instead of blocking the export.
func _warn_if_template_lacks_js_bridge(engine_js_path: String) -> bool:
	if _read_text(engine_js_path).contains("GodotJSWrapper"):
		return false
	_log(
		"  [color=red]⚠ 引擎模板的 godot.js 缺少 JavaScriptBridge (GodotJSWrapper)。"
		+ "javascript_eval=no 会移除此接口，MiniGameSDK 将无法调用任何宿主 API（is_mini_game 始终为 false）。"
		+ "请下载并导入匹配的 r2 模板，或用 javascript_eval=yes 重建。\n"
		+ "  The engine template's godot.js is missing JavaScriptBridge (GodotJSWrapper). "
		+ "Building with javascript_eval=no removes the bridge that MiniGameSDK requires, so every host API is unavailable. "
		+ "Download and import the matching r2 template or rebuild with javascript_eval=yes.[/color]"
	)
	return true


func _validate_template_sources(platform: String) -> Error:
	var required := PackedStringArray()
	for src_rel in COMMON_TEMPLATE_MAPPINGS:
		required.append(TEMPLATES + "common/" + str(src_rel))
	var platform_dir := TEMPLATES + platform + "/"
	for filename in ["game.js", "game.json.template", "project.config.json.template"]:
		required.append(platform_dir + filename)
	if bool(PLATFORM_CONTRACTS[platform].requires_private_config):
		required.append(platform_dir + "project.private.config.json.template")
	for path in required:
		if not _is_nonempty_file(path):
			_log("[color=red]缺少或为空的运行时模板: %s[/color]" % path)
			return ERR_FILE_NOT_FOUND
	return OK


func _log_template_candidate_errors() -> void:
	for candidate_value in _template_candidates():
		var candidate: Dictionary = candidate_value
		var candidate_bundle = TemplateBundle.load_from_directory(
			str(candidate.get("source", "unknown")),
			str(candidate.get("root", "")),
			get_godot_version_key(),
			_editor_commit_string(),
			int(candidate.get("priority", 0)),
		)
		_log("  %s: %s" % [candidate_bundle.source, candidate_bundle.error])


static func _required_output_files(platform: String) -> PackedStringArray:
	var required: PackedStringArray = [
		"adapter.js",
		"audio/demo-tone.wav",
		"engine/game.js",
		"engine/godot.wasm.br",
		"engine/godot.zip",
		"fetch.js",
		"game.js",
		"game.json",
		"images/background.png",
		"images/logo.png",
		"js/image_loader.js",
		"js/libs/godot.js",
		"js/libs/sdk.js",
		"js/loader.js",
		"js/platform_runtime.js",
		"js/worker/position_reporting.js",
		"project.config.json",
		"subpacks/game.js",
		OUTPUT_MANIFEST,
	]
	if (
		PLATFORM_CONTRACTS.has(platform)
		and bool(PLATFORM_CONTRACTS[platform].requires_private_config)
	):
		required.append("project.private.config.json")
	return required


func _write_output_manifest(
	output_dir: String,
	platform: String,
	orientation: String,
	bundle,
) -> Error:
	var required_files: Array = []
	for path in _required_output_files(platform):
		required_files.append(path)
	var source_artifacts: Variant = bundle.manifest.get("artifacts", {})
	if not source_artifacts is Dictionary:
		return ERR_INVALID_DATA
	var output_artifacts := {}
	for relative_path in required_files:
		if relative_path == OUTPUT_MANIFEST:
			continue
		var full_path := output_dir.path_join(relative_path)
		var metadata: Dictionary = {}
		if _staged_artifacts.has(relative_path):
			var cached: Dictionary = _staged_artifacts[relative_path]
			if _file_size(full_path) == int(cached.get("size", -1)):
				metadata = cached
		if metadata.is_empty():
			metadata = _file_metadata(full_path)
		if metadata.is_empty():
			return ERR_FILE_NOT_FOUND
		output_artifacts[relative_path] = metadata
	var source_wasm: Variant = source_artifacts.get("godot.wasm.br", {})
	if (
		not source_wasm is Dictionary
		or str(source_wasm.get("sha256", "")).to_lower()
		!= str(output_artifacts["engine/godot.wasm.br"].get("sha256", "")).to_lower()
	):
		return ERR_FILE_CORRUPT
	var value := {
		"schema_version": OutputGuard.SCHEMA_VERSION,
		"tool": "godot_mini_game",
		"ownership": "managed-output",
		"platform": platform,
		"platform_contract": {
			"runtime_type": str(PLATFORM_CONTRACTS[platform].runtime_type),
			"api_namespace": str(PLATFORM_CONTRACTS[platform].api_namespace),
			"subpackage_field": str(
				PLATFORM_CONTRACTS[platform].subpackage_field),
		},
		"orientation": orientation,
		"generated_at": Time.get_datetime_string_from_system(true),
		"required_files": required_files,
		"output_artifacts": output_artifacts,
		"template": {
			"source": bundle.source,
			"godot_version": bundle.godot_version,
			"godot_commit": bundle.godot_commit,
			"emscripten_version": bundle.emscripten_version,
			"bridge_abi": int(bundle.manifest.get("bridgeAbi", 0)),
			"revision": int(bundle.manifest.get("revision", 0)),
			"profile": str(bundle.manifest.get("profile", "")),
			"target": str(bundle.manifest.get("target", "")),
			"source_artifacts": source_artifacts.duplicate(true),
		},
	}
	return _write_text(
		output_dir.path_join(OUTPUT_MANIFEST), JSON.stringify(value, "\t") + "\n")


func _validate_output_manifest(
	output_dir: String,
	platform: String,
	verify_hashes: bool = true,
) -> Error:
	if not SUPPORTED_PLATFORMS.has(platform):
		return ERR_INVALID_PARAMETER
	var manifest_path := output_dir.path_join(OUTPUT_MANIFEST)
	var manifest_value := _read_json_dictionary(manifest_path)
	if manifest_value.is_empty():
		_log("  [color=red]所有权清单缺失或无效[/color]")
		return ERR_INVALID_DATA
	if (
		int(manifest_value.get("schema_version", 0)) != OutputGuard.SCHEMA_VERSION
		or str(manifest_value.get("tool", "")) != "godot_mini_game"
		or str(manifest_value.get("ownership", "")) != "managed-output"
		or str(manifest_value.get("platform", "")) != platform
	):
		_log("  [color=red]所有权清单元数据不匹配[/color]")
		return ERR_INVALID_DATA
	var platform_contract_value: Variant = manifest_value.get(
		"platform_contract", {})
	if not platform_contract_value is Dictionary:
		return ERR_INVALID_DATA
	var platform_contract: Dictionary = platform_contract_value
	var expected_contract: Dictionary = PLATFORM_CONTRACTS[platform]
	if (
		str(platform_contract.get("runtime_type", ""))
		!= str(expected_contract.runtime_type)
		or str(platform_contract.get("api_namespace", ""))
		!= str(expected_contract.api_namespace)
		or str(platform_contract.get("subpackage_field", ""))
		!= str(expected_contract.subpackage_field)
	):
		_log("  [color=red]所有权清单平台契约不匹配[/color]")
		return ERR_INVALID_DATA

	var template_value: Variant = manifest_value.get("template", {})
	if not template_value is Dictionary:
		_log("  [color=red]所有权清单缺少模板身份[/color]")
		return ERR_INVALID_DATA
	var template: Dictionary = template_value
	if (
		TemplateBundle.normalize_version(str(template.get("godot_version", ""))).is_empty()
		or TemplateBundle.normalize_commit(
			str(template.get("godot_commit", ""))).length() != 40
		or TemplateBundle.normalize_emscripten_version(
			str(template.get("emscripten_version", ""))).is_empty()
		or int(template.get("bridge_abi", 0)) != TemplateBundle.BRIDGE_ABI
		or int(template.get("revision", 0)) < 1
		or str(template.get("profile", "")) != TemplateBundle.PROFILE
		or str(template.get("target", "")) != TemplateBundle.TARGET
	):
		_log("  [color=red]所有权清单模板身份无效[/color]")
		return ERR_INVALID_DATA

	var listed_value: Variant = manifest_value.get("required_files", [])
	if not listed_value is Array:
		return ERR_INVALID_DATA
	var listed: Array = listed_value
	var artifacts_value: Variant = manifest_value.get("output_artifacts", {})
	if not artifacts_value is Dictionary:
		return ERR_INVALID_DATA
	var output_artifacts: Dictionary = artifacts_value
	var zero_byte_allowed: PackedStringArray = (
		PackedStringArray()
		if platform == "tiktok"
		else PackedStringArray(["engine/game.js", "subpacks/game.js"])
	)
	for relative_path in _required_output_files(platform):
		if not listed.has(relative_path):
			_log("  [color=red]所有权清单未列出: %s[/color]" % relative_path)
			return ERR_INVALID_DATA
		var path := output_dir.path_join(relative_path)
		if not FileAccess.file_exists(path):
			_log("  [color=red]最终产物缺失: %s[/color]" % relative_path)
			return ERR_FILE_NOT_FOUND
		if relative_path == OUTPUT_MANIFEST:
			continue
		if not zero_byte_allowed.has(relative_path) and not _is_nonempty_file(path):
			_log("  [color=red]最终产物为空: %s[/color]" % relative_path)
			return ERR_INVALID_DATA
		var expected_value: Variant = output_artifacts.get(relative_path, {})
		if not expected_value is Dictionary:
			_log("  [color=red]产物清单缺少哈希: %s[/color]" % relative_path)
			return ERR_INVALID_DATA
		var expected: Dictionary = expected_value
		if verify_hashes:
			var actual := _file_metadata(path)
			if (
				actual.is_empty()
				or int(expected.get("size", -1)) != int(actual.get("size", -2))
				or str(expected.get("sha256", "")) != str(actual.get("sha256", ""))
			):
				_log("  [color=red]产物大小或 SHA-256 不匹配: %s[/color]" % relative_path)
				return ERR_FILE_CORRUPT
		else:
			if _file_size(path) != int(expected.get("size", -1)):
				_log("  [color=red]产物大小不匹配: %s[/color]" % relative_path)
				return ERR_FILE_CORRUPT

	var json_files: PackedStringArray = [
		"game.json", "project.config.json", OUTPUT_MANIFEST,
	]
	if bool(PLATFORM_CONTRACTS[platform].requires_private_config):
		json_files.append("project.private.config.json")
	for relative_path in json_files:
		if _read_json_dictionary(output_dir.path_join(relative_path)).is_empty():
			_log("  [color=red]JSON 文件无效: %s[/color]" % relative_path)
			return ERR_INVALID_DATA
	return _validate_platform_configuration(output_dir, platform)


func _validate_platform_configuration(
	output_dir: String, platform: String,
) -> Error:
	if not PLATFORM_CONTRACTS.has(platform):
		return ERR_INVALID_PARAMETER
	var contract: Dictionary = PLATFORM_CONTRACTS[platform]
	var game_config := _read_json_dictionary(output_dir.path_join("game.json"))
	var expected_field := str(contract.subpackage_field)
	var forbidden_field := (
		"subPackages" if expected_field == "subpackages" else "subpackages")
	if game_config.has(forbidden_field):
		_log(
			"  [color=red]%s 的 game.json 不允许字段 %s；必须使用 %s[/color]"
			% [contract.display_name, forbidden_field, expected_field]
		)
		return ERR_INVALID_DATA
	var packages_value: Variant = game_config.get(expected_field, null)
	if not packages_value is Array:
		_log(
			"  [color=red]%s 的 game.json 缺少数组字段 %s[/color]"
			% [contract.display_name, expected_field]
		)
		return ERR_INVALID_DATA
	var packages: Array = packages_value
	var expected_packages := {
		"engine": "engine/",
		"subpacks": "subpacks/",
	}
	var seen := {}
	for package_value in packages:
		if not package_value is Dictionary:
			return ERR_INVALID_DATA
		var package: Dictionary = package_value
		var package_name := str(package.get("name", ""))
		var package_root := str(package.get("root", ""))
		if (
			not expected_packages.has(package_name)
			or str(expected_packages[package_name]) != package_root
			or seen.has(package_name)
		):
			_log("  [color=red]分包配置无效: %s → %s[/color]" % [
				package_name, package_root,
			])
			return ERR_INVALID_DATA
		seen[package_name] = true
	if seen.size() != expected_packages.size():
		_log("  [color=red]game.json 必须声明 engine 和 subpacks 分包[/color]")
		return ERR_INVALID_DATA

	var project_config := _read_json_dictionary(
		output_dir.path_join("project.config.json"))
	if (
		not project_config.has("appid")
		or not project_config.get("appid") is String
		or (
			platform == "tiktok"
			and str(project_config.get("appid", "")).strip_edges().is_empty()
		)
		or str(project_config.get("compileType", "")) != "game"
		or not project_config.get("projectname", "") is String
	):
		_log("  [color=red]project.config.json 缺少小游戏项目身份字段[/color]")
		return ERR_INVALID_DATA

	if bool(contract.forbids_javascript_eval):
		var godot_js := _read_text(output_dir.path_join("js/libs/godot.js"))
		if godot_js.is_empty() or godot_js.contains("eval("):
			_log("  [color=red]TikTok 产物中禁止 JavaScript eval()[/color]")
			return ERR_INVALID_DATA
	return OK


## Swaps only exporter-owned top-level paths. User files beside those paths
## are never moved or deleted. Every old path is backed up before the first
## staged path is published, and any rename failure rolls the swap back.
func _publish_staging(
	staging_dir: String,
	output_dir: String,
	platform: String,
	expected_state_token: String,
	skip_staged_rehash: bool = false,
) -> Error:
	_publish_recovery_required = false
	if expected_state_token.is_empty():
		return ERR_INVALID_PARAMETER
	var validation_err := _validate_output_manifest(
		staging_dir, platform, not skip_staged_rehash)
	if validation_err != OK:
		return validation_err

	var lock_path := _output_lock_path(output_dir)
	var lock_err := _acquire_output_lock(lock_path)
	if lock_err != OK:
		_log_existing_publish_journal(lock_path)
		return lock_err

	var journal_path := lock_path.path_join(PUBLISH_JOURNAL)
	var journal := {
		"schema_version": PUBLISH_JOURNAL_SCHEMA_VERSION,
		"tool": "godot_mini_game",
		"phase": "locked",
		"output_dir": output_dir,
		"staging_dir": staging_dir,
		"backup_dir": "",
		"platform": platform,
		"old_moved": [],
		"new_moved": [],
	}
	var journal_err := _write_publish_journal(journal_path, journal)
	if journal_err != OK:
		_release_output_lock(lock_path)
		return journal_err

	var publish_err := _publish_staging_locked(
		staging_dir,
		output_dir,
		platform,
		expected_state_token,
		journal_path,
		journal,
	)
	if not _publish_recovery_required:
		if FileAccess.file_exists(journal_path):
			DirAccess.remove_absolute(journal_path)
		_release_output_lock(lock_path)
	else:
		_log("[color=red]发布锁与恢复日志已保留: %s[/color]" % lock_path)
	return publish_err


func _publish_staging_locked(
	staging_dir: String,
	output_dir: String,
	platform: String,
	expected_state_token: String,
	journal_path: String,
	journal: Dictionary,
) -> Error:
	var current_state := OutputGuard.inspect(
		output_dir,
		ProjectSettings.globalize_path("res://"),
		MANAGED_FILES,
		MANAGED_DIRS,
	)
	if (
		not bool(current_state.get("ok", false))
		or str(current_state.get("state_token", "")) != expected_state_token
	):
		_log("[color=red]导出期间输出目录发生变化，拒绝覆盖[/color]")
		return ERR_BUSY
	if FileAccess.file_exists(output_dir):
		return ERR_ALREADY_EXISTS

	var output_existed := DirAccess.dir_exists_absolute(output_dir)
	var mkdir_err := DirAccess.make_dir_recursive_absolute(output_dir)
	if mkdir_err != OK:
		return mkdir_err
	var backup_dir := _make_sibling_temp_path(output_dir, "export-backup")
	mkdir_err = DirAccess.make_dir_recursive_absolute(backup_dir)
	if mkdir_err != OK:
		if not output_existed and _directory_is_empty(output_dir):
			DirAccess.remove_absolute(output_dir)
		return mkdir_err
	var journal_err := _update_publish_journal(
		journal_path, journal, "backup_ready", backup_dir, [], [])
	if journal_err != OK:
		_rm_rf(backup_dir)
		if not output_existed and _directory_is_empty(output_dir):
			DirAccess.remove_absolute(output_dir)
		return journal_err

	var old_moved: Array[String] = []
	var new_moved: Array[String] = []
	journal_err = _update_publish_journal(
		journal_path, journal, "backing_up", backup_dir, old_moved, new_moved)
	if journal_err != OK:
		_rm_rf(backup_dir)
		return journal_err
	for relative_path in _managed_top_level_paths():
		var old_path := output_dir.path_join(relative_path)
		if not _path_exists(old_path):
			continue
		var err := DirAccess.rename_absolute(old_path, backup_dir.path_join(relative_path))
		if err != OK:
			var rollback_err := _rollback_publish(
				output_dir, backup_dir, old_moved, new_moved, output_existed)
			return rollback_err if rollback_err != OK else err
		old_moved.append(relative_path)
		journal_err = _update_publish_journal(
			journal_path, journal, "backing_up", backup_dir, old_moved, new_moved)
		if journal_err != OK:
			var rollback_err := _rollback_publish(
				output_dir, backup_dir, old_moved, new_moved, output_existed)
			return rollback_err if rollback_err != OK else journal_err

	journal_err = _update_publish_journal(
		journal_path, journal, "publishing", backup_dir, old_moved, new_moved)
	if journal_err != OK:
		var rollback_err := _rollback_publish(
			output_dir, backup_dir, old_moved, new_moved, output_existed)
		return rollback_err if rollback_err != OK else journal_err
	for relative_path in _managed_top_level_paths():
		var staged_path := staging_dir.path_join(relative_path)
		if not _path_exists(staged_path):
			continue
		var err := DirAccess.rename_absolute(staged_path, output_dir.path_join(relative_path))
		if err != OK:
			var rollback_err := _rollback_publish(
				output_dir, backup_dir, old_moved, new_moved, output_existed)
			return rollback_err if rollback_err != OK else err
		new_moved.append(relative_path)
		journal_err = _update_publish_journal(
			journal_path, journal, "publishing", backup_dir, old_moved, new_moved)
		if journal_err != OK:
			var rollback_err := _rollback_publish(
				output_dir, backup_dir, old_moved, new_moved, output_existed)
			return rollback_err if rollback_err != OK else journal_err

	journal_err = _update_publish_journal(
		journal_path, journal, "committed", backup_dir, old_moved, new_moved)
	if journal_err != OK:
		var rollback_err := _rollback_publish(
			output_dir, backup_dir, old_moved, new_moved, output_existed)
		return rollback_err if rollback_err != OK else journal_err

	_rm_rf(backup_dir)
	_rm_rf(staging_dir)
	return OK


func _rollback_publish(
	output_dir: String,
	backup_dir: String,
	old_moved: Array[String],
	new_moved: Array[String],
	output_existed: bool,
) -> Error:
	var rollback_error := OK
	for relative_path in new_moved:
		var published_path := output_dir.path_join(relative_path)
		_remove_path(published_path)
		if _path_exists(published_path) and rollback_error == OK:
			rollback_error = ERR_CANT_CREATE
	for relative_path in old_moved:
		var backup_path := backup_dir.path_join(relative_path)
		if _path_exists(backup_path):
			var restore_err := DirAccess.rename_absolute(
				backup_path, output_dir.path_join(relative_path))
			if restore_err != OK and rollback_error == OK:
				rollback_error = restore_err
	if rollback_error == OK:
		_rm_rf(backup_dir)
		if not output_existed and _directory_is_empty(output_dir):
			DirAccess.remove_absolute(output_dir)
	else:
		_publish_recovery_required = true
		_log("[color=red]自动回滚未完成；旧产物保留在恢复目录: %s[/color]" % backup_dir)
	return rollback_error


func _replace_directory_transaction(staging_dir: String, target_dir: String) -> Error:
	if not DirAccess.dir_exists_absolute(staging_dir):
		return ERR_FILE_NOT_FOUND
	if FileAccess.file_exists(target_dir):
		return ERR_ALREADY_EXISTS
	var parent_err := DirAccess.make_dir_recursive_absolute(target_dir.get_base_dir())
	if parent_err != OK:
		return parent_err
	var backup_dir := _make_sibling_temp_path(target_dir, "directory-backup")
	var had_target := DirAccess.dir_exists_absolute(target_dir)
	if had_target:
		var backup_err := DirAccess.rename_absolute(target_dir, backup_dir)
		if backup_err != OK:
			return backup_err
	var publish_err := DirAccess.rename_absolute(staging_dir, target_dir)
	if publish_err != OK:
		if had_target and DirAccess.dir_exists_absolute(backup_dir):
			var restore_err := DirAccess.rename_absolute(backup_dir, target_dir)
			if restore_err != OK:
				_log("[color=red]模板目录回滚失败；旧模板保留在恢复目录: %s[/color]" % backup_dir)
				return restore_err
		return publish_err
	if had_target:
		_rm_rf(backup_dir)
	return OK


static func _managed_top_level_paths() -> Array[String]:
	var paths: Array[String] = []
	for filename in MANAGED_FILES:
		paths.append(filename)
	for dirname in MANAGED_DIRS:
		paths.append(dirname)
	return paths


static func _make_sibling_temp_path(target_path: String, label: String) -> String:
	var target := target_path.simplify_path().trim_suffix("/")
	var token := "%d-%d" % [OS.get_process_id(), Time.get_ticks_usec()]
	return target.get_base_dir().path_join(
		".%s.%s-%s" % [target.get_file(), label, token])


static func _output_lock_path(output_path: String) -> String:
	var target := output_path.simplify_path().trim_suffix("/")
	return target.get_base_dir().path_join(
		".%s.godot-mini-game.lock" % target.get_file())


static func _acquire_output_lock(lock_path: String) -> Error:
	return DirAccess.make_dir_absolute(lock_path)


static func _release_output_lock(lock_path: String) -> void:
	if DirAccess.dir_exists_absolute(lock_path):
		DirAccess.remove_absolute(lock_path)


func _write_publish_journal(path: String, journal: Dictionary) -> Error:
	return _write_text(path, JSON.stringify(journal, "\t") + "\n")


func _update_publish_journal(
	path: String,
	journal: Dictionary,
	phase: String,
	backup_dir: String,
	old_moved: Array,
	new_moved: Array,
) -> Error:
	journal.phase = phase
	journal.backup_dir = backup_dir
	journal.old_moved = old_moved.duplicate()
	journal.new_moved = new_moved.duplicate()
	journal.updated_at = Time.get_datetime_string_from_system(true)
	return _write_publish_journal(path, journal)


func _log_existing_publish_journal(lock_path: String) -> void:
	var journal_path := lock_path.path_join(PUBLISH_JOURNAL)
	var journal := _read_json_dictionary(journal_path)
	if journal.is_empty():
		_log("[color=red]另一个发布正在进行，或存在无效的遗留发布锁: %s[/color]" % lock_path)
		return
	_log("[color=red]检测到未完成发布（阶段: %s）。恢复日志: %s[/color]" % [
		str(journal.get("phase", "unknown")), journal_path,
	])
	for key in ["output_dir", "staging_dir", "backup_dir"]:
		var value := str(journal.get(key, ""))
		if not value.is_empty():
			_log("  %s: %s" % [key, value])


static func _path_exists(path: String) -> bool:
	return FileAccess.file_exists(path) or DirAccess.dir_exists_absolute(path)


static func _is_nonempty_file(path: String) -> bool:
	if not FileAccess.file_exists(path):
		return false
	var file := FileAccess.open(path, FileAccess.READ)
	if not file:
		return false
	var has_content := file.get_length() > 0
	file.close()
	return has_content


static func _read_json_dictionary(path: String) -> Dictionary:
	if not FileAccess.file_exists(path):
		return {}
	var file := FileAccess.open(path, FileAccess.READ)
	if not file:
		return {}
	var parsed: Variant = JSON.parse_string(file.get_as_text())
	file.close()
	return parsed if parsed is Dictionary else {}


static func _read_text(path: String) -> String:
	if not FileAccess.file_exists(path):
		return ""
	var file := FileAccess.open(path, FileAccess.READ)
	if not file:
		return ""
	var content := file.get_as_text()
	var read_error := file.get_error()
	file.close()
	return content if read_error == OK else ""


static func _file_metadata(path: String) -> Dictionary:
	if not FileAccess.file_exists(path):
		return {}
	var file := FileAccess.open(path, FileAccess.READ)
	if not file:
		return {}
	var size := file.get_length()
	file.close()
	return {
		"size": size,
		"sha256": FileAccess.get_sha256(path).to_lower(),
	}


static func _file_size(path: String) -> int:
	var file := FileAccess.open(path, FileAccess.READ)
	if not file:
		return -1
	var size := file.get_length()
	file.close()
	return size


func _remove_path(path: String) -> void:
	if DirAccess.dir_exists_absolute(path):
		_rm_rf(path)
	elif FileAccess.file_exists(path):
		DirAccess.remove_absolute(path)


static func _directory_is_empty(path: String) -> bool:
	var directory := DirAccess.open(path)
	if not directory:
		return true
	directory.list_dir_begin()
	var entry := directory.get_next()
	directory.list_dir_end()
	return entry.is_empty()


## Recursive directory delete. Stays inside the directory we were given —
## DirAccess refuses to escape, so this can't accidentally walk up.
func _rm_rf(global_path: String) -> void:
	var da := DirAccess.open(global_path)
	if not da:
		return
	da.include_hidden = true
	da.list_dir_begin()
	var entry := da.get_next()
	while entry != "":
		var child := global_path.path_join(entry)
		if da.is_link(entry):
			DirAccess.remove_absolute(child)
		elif da.current_is_dir():
			_rm_rf(child)
		else:
			DirAccess.remove_absolute(child)
		entry = da.get_next()
	da.list_dir_end()
	DirAccess.remove_absolute(global_path)


# ─── Step 1: Export PCK ────────────────────────────────────────────

## Spawns a separate headless Godot process to write the `.pck` and awaits
## its completion without freezing the editor.
##
## Previous implementation called `OS.execute(..., true)` which blocks the
## main thread; large projects pinned the editor for tens of seconds at a
## time. `OS.create_process` returns immediately and we poll via SceneTree
## timer, yielding to the editor so the dock stays responsive.
##
## Failed, cancelled, and timed-out jobs retain their full child log. Once
## termination is confirmed, archive that log outside staging before cleanup.
func _export_pck(
	preset_name: String,
	pck_path: String,
	on_process_started: Callable = Callable(),
) -> Error:
	if _pack_in_progress or _active_pack_pid > 0:
		return ERR_BUSY
	_pack_in_progress = true
	_cancel_requested = false
	_pack_stop_result = OK
	_preserve_failed_stage = false
	last_pack_log_path = ""
	var result := await _export_pck_impl(preset_name, pck_path, on_process_started)
	_pack_in_progress = false
	return result


func _export_pck_impl(
	preset_name: String,
	pck_path: String,
	on_process_started: Callable = Callable(),
) -> Error:
	if _active_pack_pid > 0:
		return ERR_BUSY
	if not is_finite(pack_timeout_seconds) or pack_timeout_seconds <= 0:
		return ERR_INVALID_PARAMETER
	var godot_path := OS.get_executable_path()
	var project_path := ProjectSettings.globalize_path("res://")
	var global_pck := ProjectSettings.globalize_path(pck_path)
	var child_log := pck_path.get_base_dir().path_join(".godot-pack-export.log")
	var global_child_log := ProjectSettings.globalize_path(child_log)

	var args: PackedStringArray = [
		"--headless",
		"--quiet",
		"--log-file", global_child_log,
		"--path", project_path,
		"--export-pack", preset_name,
		global_pck,
	]

	_log("  执行: %s %s" % [godot_path, " ".join(args)])

	var pid := _create_pack_process(godot_path, args)
	if pid <= 0:
		_log("  [color=red]无法启动 Godot 子进程[/color]")
		return ERR_CANT_FORK

	_active_pack_pid = pid
	_pack_stop_result = OK
	var started_ms := Time.get_ticks_msec()
	if on_process_started.is_valid():
		var parallel_err: Error = on_process_started.call()
		if parallel_err != OK:
			_stop_pack_process(parallel_err)
			if FileAccess.file_exists(child_log):
				DirAccess.remove_absolute(global_child_log)
			return parallel_err
	var wait_error := await _wait_for_pack_process()
	if wait_error != OK:
		_log_child_process_tail(child_log)
		_preserve_pack_failure_log(child_log)
		return wait_error

	var exit_code := OS.get_process_exit_code(pid)
	if exit_code != 0:
		_log_child_process_tail(child_log)
		_preserve_pack_failure_log(child_log)
		_log("  [color=red]导出 PCK 失败 (exit=%d)，请在终端手动重跑命令查看详细错误[/color]" % exit_code)
		return ERR_COMPILATION_FAILED

	if not FileAccess.file_exists(pck_path):
		_log_child_process_tail(child_log)
		_preserve_pack_failure_log(child_log)
		_log("  [color=red]PCK 文件未生成[/color]")
		return ERR_FILE_NOT_FOUND

	if FileAccess.file_exists(child_log):
		DirAccess.remove_absolute(global_child_log)
	_log("  PCK 已导出 → engine/godot.zip (耗时 %.1fs)" % (
		(Time.get_ticks_msec() - started_ms) / 1000.0))
	return OK


func _create_pack_process(executable: String, args: PackedStringArray) -> int:
	return OS.create_process(executable, args)


func _wait_for_pack_process() -> Error:
	var tree := Engine.get_main_loop() as SceneTree
	var started_ms := Time.get_ticks_msec()
	var next_heartbeat_ms := started_ms + 4000
	while _active_pack_pid > 0 and _pack_stop_result == OK and OS.is_process_running(_active_pack_pid):
		var now := Time.get_ticks_msec()
		if _cancel_requested or now - started_ms >= pack_timeout_seconds * 1000.0:
			var stop_error := ERR_SKIP if _cancel_requested else ERR_TIMEOUT
			_log("  正在取消资源导出 ..." if _cancel_requested else "  [color=red]资源导出超时，正在停止子进程[/color]")
			_pack_stop_result = _stop_pack_process(stop_error)
			return _pack_stop_result
		if tree:
			await tree.create_timer(0.1).timeout
		else:
			OS.delay_msec(100)
		if now >= next_heartbeat_ms:
			_log("  ...导出中 (%ds)" % ((now - started_ms) / 1000))
			next_heartbeat_ms = now + 4000
	if _pack_stop_result != OK:
		return _pack_stop_result
	_active_pack_pid = -1
	return ERR_SKIP if _cancel_requested else OK


func _stop_pack_process(reason: Error) -> Error:
	if _active_pack_pid <= 0:
		return reason
	if not OS.is_process_running(_active_pack_pid):
		_active_pack_pid = -1
		return reason
	var kill_error := OS.kill(_active_pack_pid)
	if kill_error != OK:
		_preserve_failed_stage = true
		_log("  [color=red]无法停止导出子进程 %d: %s[/color]" % [
			_active_pack_pid, error_string(kill_error)])
		return kill_error
	# Godot's Unix kill waits for the child and reaps it. Polling that PID
	# again causes ECHILD errors. Windows requests termination but drops the
	# process handle immediately; retain staging rather than race pending I/O.
	if OS.get_name() == "Windows":
		_preserve_failed_stage = true
	_active_pack_pid = -1
	return reason


func _preserve_pack_failure_log(path: String) -> void:
	if not FileAccess.file_exists(path):
		return
	if _preserve_failed_stage:
		last_pack_log_path = ProjectSettings.globalize_path(path)
	else:
		var log_name := "export-%d-%d.log" % [OS.get_process_id(), Time.get_ticks_usec()]
		var target := ProjectSettings.globalize_path(pack_log_directory.path_join(log_name))
		if _copy_file(path, target) == OK:
			last_pack_log_path = target
		else:
			# Retain the original if archiving fails (for example, disk full).
			_preserve_failed_stage = true
			last_pack_log_path = ProjectSettings.globalize_path(path)
	_log("  完整导出日志: %s" % last_pack_log_path)


func _log_child_process_tail(path: String) -> void:
	var file := FileAccess.open(path, FileAccess.READ)
	if not file:
		return
	# Bound diagnostic reads even when a failing importer produces a huge log.
	var start := maxi(0, file.get_length() - 65536)
	file.seek(start)
	var lines := file.get_buffer(file.get_length() - start).get_string_from_utf8().split("\n", false)
	file.close()
	var first := maxi(0, lines.size() - 20)
	for index in range(first, lines.size()):
		_log("    Godot: %s" % str(lines[index]))


# ─── Step 2: Obtain engine files ──────────────────────────────────

func _obtain_engine_files(
	output_dir: String, bundle, platform: String = "wechat",
) -> Error:
	if not SUPPORTED_PLATFORMS.has(platform):
		return ERR_INVALID_PARAMETER
	if not bundle or not bundle.valid:
		_log("[color=red]引擎模板束无效[/color]")
		return ERR_INVALID_DATA
	var artifacts_value: Variant = bundle.manifest.get("artifacts", {})
	if not artifacts_value is Dictionary:
		return ERR_INVALID_DATA
	var artifacts: Dictionary = artifacts_value
	var js_entry: Variant = artifacts.get("godot.js", {})
	var wasm_entry: Variant = artifacts.get("godot.wasm.br", {})
	if not js_entry is Dictionary or not wasm_entry is Dictionary:
		return ERR_INVALID_DATA
	var expected_js_hash := str(js_entry.get("sha256", "")).to_lower()
	var expected_wasm_hash := str(wasm_entry.get("sha256", "")).to_lower()
	var js_dst := output_dir.path_join("js/libs/godot.js")
	var wasm_dst := output_dir.path_join("engine/godot.wasm.br")
	var js_copy := _copy_file_with_sha256(bundle.javascript_path, js_dst)
	var err: Error = int(js_copy.get("error", ERR_CANT_CREATE))
	if err == OK and str(js_copy.get("sha256", "")) != expected_js_hash:
		err = ERR_FILE_CORRUPT
	var wasm_copy := {}
	if err == OK:
		wasm_copy = _copy_file_with_sha256(bundle.wasm_path, wasm_dst)
		err = int(wasm_copy.get("error", ERR_CANT_CREATE))
	if err == OK and str(wasm_copy.get("sha256", "")) != expected_wasm_hash:
		err = ERR_FILE_CORRUPT
	if err != OK:
		_log("[color=red]复制引擎模板束失败: %s[/color]" % error_string(err))
		return err
	_staged_artifacts["engine/godot.wasm.br"] = {
		"size": int(wasm_copy.size),
		"sha256": str(wasm_copy.sha256),
	}
	_log("  已使用 %s 模板束 (%s)" % [bundle.source, bundle.godot_version])
	return _patch_godot_js(js_dst, platform)


func _patch_godot_js(path: String, platform: String = "wechat") -> Error:
	if not SUPPORTED_PLATFORMS.has(platform):
		return ERR_INVALID_PARAMETER
	var f := FileAccess.open(path, FileAccess.READ)
	if not f:
		return FileAccess.get_open_error()
	var content := f.get_as_text()
	var read_error := f.get_error()
	f.close()
	if read_error != OK:
		return read_error

	# Prepend scope-level vars so bare `document`/`window` inside the Emscripten
	# IIFE resolve to our adapter polyfills instead of the devtools' native objects.
	var preamble := "if(typeof GameGlobal!==\"undefined\"&&GameGlobal.__adapter){var document=GameGlobal.__adapter.document;var window=GameGlobal.__adapter.window||GameGlobal;var navigator=GameGlobal.__adapter.navigator;}\n"

	var postamble := "\nif(typeof Engine!==\"undefined\")GameGlobal.Engine=Engine;if(typeof Godot!==\"undefined\")GameGlobal.Godot=Godot;\n"

	var modified := false
	if not content.begins_with("if(typeof GameGlobal"):
		content = preamble + content
		modified = true
	if content.find("GameGlobal.Engine=Engine") == -1:
		content = content + postamble
		modified = true

	# Mini-game canvas parentElement is a non-configurable native getter
	# returning null. Patch direct accesses to use a safe fallback.
	var _pe := "GodotConfig.canvas.parentElement.appendChild("
	var _pe_patched := "(GodotConfig.canvas.parentElement||document.body).appendChild("
	if content.find(_pe) != -1:
		content = content.replace(_pe, _pe_patched)
		modified = true
	elif content.find(_pe_patched) == -1:
		_log("  [color=red]godot.js 缺少 canvas parentElement 兼容补丁锚点[/color]")
		return ERR_FILE_CORRUPT

	# Replace GL.createContext to handle mini-game quirks:
	# 1) canvas may be null if findCanvasEventTarget fails (no DOM IDs)
	# 2) getContext may fail on second call (context limit)
	# 3) Fall back to cached context or GameGlobal.canvas
	var _gl_create_old := "createContext:(canvas,webGLContextAttributes)=>{if(webGLContextAttributes.renderViaOffscreenBackBuffer)webGLContextAttributes[\"preserveDrawingBuffer\"]=true;var ctx=webGLContextAttributes.majorVersion>1?canvas.getContext(\"webgl2\",webGLContextAttributes):canvas.getContext(\"webgl\",webGLContextAttributes);if(!ctx)return 0;var handle=GL.registerContext(ctx,webGLContextAttributes);return handle}"
	var _gl_create_new := "createContext:(canvas,webGLContextAttributes)=>{if(!canvas&&typeof GameGlobal!==\"undefined\")canvas=GameGlobal.canvas;if(!canvas){console.error(\"[GL] no canvas\");return 0}var type=webGLContextAttributes.majorVersion>1?\"webgl2\":\"webgl\";var dbg=typeof GameGlobal!==\"undefined\"&&!!GameGlobal.__godotDebug;if(dbg)console.log(\"[GL.createContext] type=\"+type);var ctx=canvas.getContext(type,webGLContextAttributes);if(!ctx)ctx=canvas.getContext(type);if(!ctx&&canvas.__glctx)ctx=canvas.__glctx;if(!ctx&&typeof GameGlobal!==\"undefined\"&&GameGlobal.canvas&&GameGlobal.canvas!==canvas){ctx=GameGlobal.canvas.getContext(type,webGLContextAttributes)||GameGlobal.canvas.getContext(type);canvas=GameGlobal.canvas}if(!ctx){console.error(\"[GL] getContext failed\");return 0}canvas.__glctx=ctx;if(dbg)console.log(\"[GL.createContext] OK\");var handle=GL.registerContext(ctx,webGLContextAttributes);return handle}"
	if content.find(_gl_create_old) != -1:
		content = content.replace(_gl_create_old, _gl_create_new)
		modified = true
	elif content.find(_gl_create_new) == -1:
		_log("  [color=red]godot.js 缺少 GL.createContext 兼容补丁锚点[/color]")
		return ERR_FILE_CORRUPT

	# Avoid copying multi-megabyte buffers (e.g. engine/godot.zip) inside
	# MEMFS.write when GodotFS.copy_to_fs installs preloaded or restored files.
	# Emscripten's MEMFS.write still forces a copy whenever buffer.buffer === HEAP8.buffer.
	var _copy_to_fs_old := "FS.writeFile(path,new Uint8Array(buffer))"
	var _copy_to_fs_new := "FS.writeFile(path,ArrayBuffer.isView(buffer)?new Uint8Array(buffer.buffer,buffer.byteOffset,buffer.byteLength):new Uint8Array(buffer),{canOwn:true})"
	if content.find(_copy_to_fs_old) != -1:
		content = content.replace(_copy_to_fs_old, _copy_to_fs_new)
		modified = true

	# Neutralize connectPositionWorklet — the position-reporting AudioWorkletNode
	# cannot be connected to real native AudioNodes in mini-game runtimes.
	# Audio playback still works; only per-sample position tracking is lost.
	var _cpw_old := "async connectPositionWorklet(start){await GodotAudio.audioPositionWorkletPromise;if(this.isCanceled){return}this._source.connect(this.getPositionWorklet());if(start){this.start()}}"
	var _cpw_new := "async connectPositionWorklet(start){if(start){this.start()}}"
	if content.find(_cpw_old) != -1:
		content = content.replace(_cpw_old, _cpw_new)
		modified = true
	elif content.find(_cpw_new) == -1:
		_log("  [color=red]godot.js 缺少 AudioWorklet 兼容补丁锚点[/color]")
		return ERR_FILE_CORRUPT

	# Mini-game hosts have no AudioWorklet. The adapter only stubs
	# audioWorklet.addModule() because GodotAudio.init() loads the position
	# worklet unconditionally. Reporting the worklet as available made Godot
	# pick the AudioWorklet driver, whose processor is a no-op stub, so the
	# mixer never ran: AudioStreamGenerator, Stream playback and bus effects
	# were silent. Report it unavailable so Godot uses the ScriptProcessor driver.
	#
	# TikTok Native keeps the original check: its WebAudio context has no
	# createScriptProcessor(), and driving the mixer through emulated
	# ScriptProcessor buffers crashed the TikTok client on a real device. Its
	# mixer therefore stays on the stub, exactly as in v0.3.0.
	var _has_worklet_old := "function _godot_audio_has_worklet(){return GodotAudio.ctx&&GodotAudio.ctx.audioWorklet?1:0}"
	var _has_worklet_new := "function _godot_audio_has_worklet(){return 0}"
	if platform == "tiktok":
		if content.find(_has_worklet_old) == -1:
			_log("  [color=red]godot.js 缺少音频驱动选择补丁锚点[/color]")
			return ERR_FILE_CORRUPT
	elif content.find(_has_worklet_old) != -1:
		content = content.replace(_has_worklet_old, _has_worklet_new)
		modified = true
	elif content.find(_has_worklet_new) == -1:
		_log("  [color=red]godot.js 缺少音频驱动选择补丁锚点[/color]")
		return ERR_FILE_CORRUPT

	# Also patch isWebGLAvailable to reuse the already-created main canvas context
	# instead of creating and leaking a second offscreen WebGL2 context.
	var _webgl_check := "return !!document.createElement('canvas').getContext(['webgl', 'webgl2'][majorVersion - 1]);"
	var _webgl_check_patched := "try{var _c=(typeof GameGlobal!==\"undefined\"&&GameGlobal.__adapter&&GameGlobal.__adapter.canvas)||document.getElementById('canvas')||document.createElement('canvas');var _r=_c.getContext(['webgl','webgl2'][majorVersion-1]);if(typeof GameGlobal!==\"undefined\"&&GameGlobal.__godotDebug)console.log('[isWebGLAvailable] v='+majorVersion+' r='+!!_r);return !!_r}catch(e){return true;}"
	if content.find(_webgl_check) != -1:
		content = content.replace(_webgl_check, _webgl_check_patched)
		modified = true
	elif content.find(_webgl_check_patched) == -1:
		_log("  [color=red]godot.js 缺少 WebGL 能力检测补丁锚点[/color]")
		return ERR_FILE_CORRUPT

	# Godot's wrapper starts WebAssembly instantiation asynchronously but returns
	# an empty object, while Emscripten ignores that async operation entirely.
	# A native mini-game instantiate rejection therefore leaves the permanent
	# `wasm-instantiate` run dependency seen on real devices. Return the operation
	# and make Emscripten observe its rejection so Engine.init() can fail normally.
	var _instantiate_wrapper_old := (
		"\t\t\t'instantiateWasm': function (imports, onSuccess) {\n"
		+ "\t\t\t\tfunction done(result) {\n"
		+ "\t\t\t\t\tonSuccess(result['instance'], result['module']);\n"
		+ "\t\t\t\t}\n"
		+ "\t\t\t\tif (typeof (WebAssembly.instantiateStreaming) !== 'undefined') {\n"
		+ "\t\t\t\t\tWebAssembly.instantiateStreaming(Promise.resolve(r), imports).then(done);\n"
		+ "\t\t\t\t} else {\n"
		+ "\t\t\t\t\tr.arrayBuffer().then(function (buffer) {\n"
		+ "\t\t\t\t\t\tWebAssembly.instantiate(buffer, imports).then(done);\n"
		+ "\t\t\t\t\t});\n"
		+ "\t\t\t\t}\n"
		+ "\t\t\t\tr = null;\n"
		+ "\t\t\t\treturn {};\n"
		+ "\t\t\t},"
	)
	var _instantiate_wrapper_new := (
		"\t\t\t'instantiateWasm': function (imports, onSuccess) {\n"
		+ "\t\t\t\tfunction done(result) {\n"
		+ "\t\t\t\t\tonSuccess(result['instance'], result['module']);\n"
		+ "\t\t\t\t}\n"
		+ "\t\t\t\tlet operation;\n"
		+ "\t\t\t\tif (typeof (WebAssembly.instantiateStreaming) !== 'undefined') {\n"
		+ "\t\t\t\t\toperation = WebAssembly.instantiateStreaming(Promise.resolve(r), imports).then(done);\n"
		+ "\t\t\t\t} else {\n"
		+ "\t\t\t\t\toperation = r.arrayBuffer().then(function (buffer) {\n"
		+ "\t\t\t\t\t\treturn WebAssembly.instantiate(buffer, imports);\n"
		+ "\t\t\t\t\t}).then(done);\n"
		+ "\t\t\t\t}\n"
		+ "\t\t\t\tr = null;\n"
		+ "\t\t\t\treturn operation;\n"
		+ "\t\t\t},"
	)
	if content.find(_instantiate_wrapper_old) != -1:
		content = content.replace(_instantiate_wrapper_old, _instantiate_wrapper_new)
		modified = true
	elif content.find(_instantiate_wrapper_new) == -1:
		_log("  [color=red]godot.js 缺少 WebAssembly wrapper 补丁锚点[/color]")
		return ERR_FILE_CORRUPT

	var _emscripten_instantiate_old := (
		"if(Module[\"instantiateWasm\"]){return new Promise((resolve,reject)=>{try{"
		+ "Module[\"instantiateWasm\"](info,(mod,inst)=>{receiveInstance(mod,inst);"
		+ "resolve(mod.exports)})}catch(e){err(`Module.instantiateWasm callback failed "
		+ "with error: ${e}`);reject(e)}})}"
	)
	var _emscripten_instantiate_new := (
		"if(Module[\"instantiateWasm\"]){return new Promise((resolve,reject)=>{try{"
		+ "var instantiateOperation=Module[\"instantiateWasm\"](info,(mod,inst)=>{"
		+ "receiveInstance(mod,inst);resolve(mod.exports)});if(instantiateOperation&&"
		+ "typeof instantiateOperation.then===\"function\")instantiateOperation.catch(reject)"
		+ "}catch(e){err(`Module.instantiateWasm callback failed with error: ${e}`);"
		+ "reject(e)}})}"
	)
	# Godot 4.7 release templates build without Emscripten assertions, which
	# drops the try/catch. A throw in the Promise executor still rejects, so
	# only the asynchronous rejection needs to be forwarded.
	var _emscripten_instantiate_plain_old := (
		"if(Module[\"instantiateWasm\"]){return new Promise((resolve,reject)=>{"
		+ "Module[\"instantiateWasm\"](info,(mod,inst)=>{receiveInstance(mod,inst);"
		+ "resolve(mod.exports)})})}"
	)
	var _emscripten_instantiate_plain_new := (
		"if(Module[\"instantiateWasm\"]){return new Promise((resolve,reject)=>{"
		+ "var instantiateOperation=Module[\"instantiateWasm\"](info,(mod,inst)=>{"
		+ "receiveInstance(mod,inst);resolve(mod.exports)});if(instantiateOperation&&"
		+ "typeof instantiateOperation.then===\"function\")instantiateOperation.catch(reject)"
		+ "})}"
	)
	if content.find(_emscripten_instantiate_old) != -1:
		content = content.replace(_emscripten_instantiate_old, _emscripten_instantiate_new)
		modified = true
	elif content.find(_emscripten_instantiate_plain_old) != -1:
		content = content.replace(
			_emscripten_instantiate_plain_old, _emscripten_instantiate_plain_new)
		modified = true
	elif (
		content.find(_emscripten_instantiate_new) == -1
		and content.find(_emscripten_instantiate_plain_new) == -1
	):
		_log("  [color=red]godot.js 缺少 Emscripten instantiate rejection 补丁锚点[/color]")
		return ERR_FILE_CORRUPT

	# Expose a controlled Emscripten FS walk so the SDK can persist user:// to
	# each host's FileSystemManager. The roots are supplied by the loader; this
	# keeps the engine wrapper platform-neutral and avoids exposing raw FS.
	var _module_copy_anchor := "Module[\"copyToFS\"]=GodotFS.copy_to_fs;"
	var _module_copy_marker := "Module[\"copyFSToAdapter\"]="
	var _module_copy_legacy := "Module[\"copyFSToAdapter\"]=async function(adapter,roots){if(!adapter||typeof adapter.writeFile!==\"function\")throw new Error(\"Persistent adapter must provide writeFile(path, data)\");var scan=async function(path){var entries;try{entries=FS.readdir(path)}catch(error){if(error&&error.errno===GodotFS.ENOENT)return;throw error}for(const name of entries){if(name===\".\"||name===\"..\")continue;const child=path.replace(/\\/$/,\"\")+\"/\"+name;const stat=FS.stat(child);if(FS.isDir(stat.mode))await scan(child);else if(FS.isFile(stat.mode))await adapter.writeFile(child,FS.readFile(child))}};for(const root of(Array.isArray(roots)?roots:GodotFS._mount_points))await scan(root)};"
	var _module_copy_patch := "if(!FS.__mgDirty&&typeof FS.open===\"function\"&&typeof FS.write===\"function\"&&typeof FS.writeFile===\"function\"&&typeof FS.unlink===\"function\"&&typeof FS.rename===\"function\"){(function(){var d=FS.__mgDirty={tracked:true,generation:0,fullRescanGen:0,dirtyGenByPath:new Map()};var norm=function(p){if(typeof p!==\"string\"||!p)return \"\";var s=p.replace(/\\\\/g,\"/\");return s[0]===\"/\"?s:\"/\"+s};var pathOf=function(p){if(typeof p===\"string\")return p;if(p&&typeof FS.getPath===\"function\"){try{return FS.getPath(p)}catch(_){}}return \"\"};var mark=function(p,full){var np=norm(p);if(!full&&np&&(np===\"/dev\"||np.indexOf(\"/dev/\")===0||np===\"/proc\"||np.indexOf(\"/proc/\")===0))return;d.generation++;if(np)d.dirtyGenByPath.set(np,d.generation);if(full)d.fullRescanGen=d.generation};var wO=FS.open;FS.open=function(p,f){var st=wO.apply(FS,arguments);if((typeof f===\"number\"&&((f&3)!==0||(f&64)!==0||(f&512)!==0))||(typeof f===\"string\"&&/[wa+]/.test(f)))mark((st&&st.path)||pathOf(p),false);return st};var wW=FS.write;FS.write=function(st){var r=wW.apply(FS,arguments);if(r>0){var sp=st&&st.path;mark(sp,!sp)}return r};var wWF=FS.writeFile;FS.writeFile=function(p){var r=wWF.apply(FS,arguments);mark(pathOf(p),false);return r};var wU=FS.unlink;FS.unlink=function(p){var r=wU.apply(FS,arguments);mark(pathOf(p),false);return r};var wR=FS.rename;FS.rename=function(o,n){var r=wR.apply(FS,arguments);mark(pathOf(o),false);mark(pathOf(n),true);return r};if(typeof FS.truncate===\"function\"){var wT=FS.truncate;FS.truncate=function(p){var r=wT.apply(FS,arguments);var tp=pathOf(p);mark(tp,!tp);return r}}if(typeof FS.ftruncate===\"function\"){var wFT=FS.ftruncate;FS.ftruncate=function(fd){var r=wFT.apply(FS,arguments);var st=typeof FS.getStream===\"function\"?FS.getStream(fd):null;var sp=st&&st.path;mark(sp,!sp);return r}}if(typeof FS.mkdir===\"function\"){var wM=FS.mkdir;FS.mkdir=function(p){var r=wM.apply(FS,arguments);mark(pathOf(p),false);return r}}if(typeof FS.mkdirTree===\"function\"){var wMT=FS.mkdirTree;FS.mkdirTree=function(p){var r=wMT.apply(FS,arguments);mark(pathOf(p),false);return r}}if(typeof FS.rmdir===\"function\"){var wRM=FS.rmdir;FS.rmdir=function(p){var r=wRM.apply(FS,arguments);mark(pathOf(p),false);return r}}})();}Module[\"getPersistentDirtyGeneration\"]=function(){return FS.__mgDirty?FS.__mgDirty.generation:0};Module[\"copyFSToAdapter\"]=function(adapter,roots){if(!adapter||typeof adapter.syncPersistentFiles!==\"function\")throw new Error(\"Persistent adapter must provide syncPersistentFiles(roots, visitFiles)\");var paths=Array.isArray(roots)?roots:GodotFS._mount_points;var readNode=typeof FS.lookupPath===\"function\"?function(p){var n=FS.lookupPath(p,{follow:true}).node;if(n&&n.contents&&n.contents.subarray)return n.contents.subarray(0,n.usedBytes||0);return FS.readFile(p)}:function(p){return FS.readFile(p)};return adapter.syncPersistentFiles(paths,function(visit){var scan=function(path){var entries;try{entries=FS.readdir(path)}catch(error){if(error&&error.errno===GodotFS.ENOENT)return;throw error}visit(path,null);for(const name of entries){if(name===\".\"||name===\"..\")continue;const child=path.replace(/\\/$/,\"\")+\"/\"+name;const stat=FS.stat(child);if(FS.isDir(stat.mode))scan(child);else if(FS.isFile(stat.mode))visit(child,function(){return readNode(child)})}};for(const root of paths)scan(root)},FS.__mgDirty||null)};"
	if content.find(_module_copy_legacy) != -1:
		content = content.replace(_module_copy_legacy, _module_copy_patch)
		modified = true
	elif content.find(_module_copy_marker) != -1 and content.find(_module_copy_patch) == -1:
		_log("  [color=red]godot.js 包含无法识别的持久化同步补丁[/color]")
		return ERR_FILE_CORRUPT
	if content.find(_module_copy_marker) == -1:
		if content.count(_module_copy_anchor) != 1:
			_log("  [color=red]godot.js 缺少唯一的 Module.copyToFS 补丁锚点[/color]")
			return ERR_FILE_CORRUPT
		content = content.replace(
			_module_copy_anchor, _module_copy_anchor + _module_copy_patch)
		modified = true
	var _module_ensure_marker := "Module[\"ensureFSDirectory\"]="
	var _module_ensure_patch := (
		"Module[\"ensureFSDirectory\"]=function(path){FS.mkdirTree(path)};")
	if content.find(_module_ensure_marker) == -1:
		if content.count(_module_copy_anchor) != 1:
			_log("  [color=red]godot.js 缺少唯一的 FS 目录补丁锚点[/color]")
			return ERR_FILE_CORRUPT
		content = content.replace(
			_module_copy_anchor, _module_copy_anchor + _module_ensure_patch)
		modified = true

	var _engine_copy_marker := "copyFSToAdapter: function (adapter, roots)"
	if content.find(_engine_copy_marker) == -1:
		var _engine_copy_anchor := (
			"\n\t\t\t/**\n"
			+ "\t\t\t * Request that the current instance quit."
		)
		if content.count(_engine_copy_anchor) != 1:
			_log("  [color=red]godot.js 缺少唯一的 Engine FS 方法补丁锚点[/color]")
			return ERR_FILE_CORRUPT
		var _engine_copy_method := (
			"\n\t\t\t/** Persist configured Emscripten FS roots through the host adapter. */\n"
			+ "\t\t\tcopyFSToAdapter: function (adapter, roots) {\n"
			+ "\t\t\t\tif (this.rtenv == null) {\n"
			+ "\t\t\t\t\treturn Promise.reject(new Error('Engine must be inited before copying files'));\n"
			+ "\t\t\t\t}\n"
			+ "\t\t\t\treturn this.rtenv['copyFSToAdapter'](adapter, roots || this.config.persistentPaths);\n"
			+ "\t\t\t},\n"
		)
		content = content.replace(
			_engine_copy_anchor, _engine_copy_method + _engine_copy_anchor)
		modified = true

	var _engine_ensure_marker := "ensureFSDirectory: function (path)"
	if content.find(_engine_ensure_marker) == -1:
		var _engine_ensure_anchor := (
			"\n\t\t\t/**\n"
			+ "\t\t\t * Request that the current instance quit."
		)
		if content.count(_engine_ensure_anchor) != 1:
			_log("  [color=red]godot.js 缺少唯一的 Engine 目录方法补丁锚点[/color]")
			return ERR_FILE_CORRUPT
		var _engine_ensure_method := (
			"\n\t\t\t/** Ensure a directory exists inside the Emscripten FS. */\n"
			+ "\t\t\tensureFSDirectory: function (path) {\n"
			+ "\t\t\t\tif (this.rtenv == null) {\n"
			+ "\t\t\t\t\tthrow new Error('Engine must be inited before creating directories');\n"
			+ "\t\t\t\t}\n"
			+ "\t\t\t\tthis.rtenv['ensureFSDirectory'](path);\n"
			+ "\t\t\t},\n"
		)
		content = content.replace(
			_engine_ensure_anchor, _engine_ensure_method + _engine_ensure_anchor)
		modified = true

	var _prototype_copy_anchor := (
		"\t\tEngine.prototype['copyToFS'] = Engine.prototype.copyToFS;")
	var _prototype_copy_patch := (
		"\t\tEngine.prototype['copyFSToAdapter'] = Engine.prototype.copyFSToAdapter;")
	if content.find(_prototype_copy_patch) == -1:
		if content.count(_prototype_copy_anchor) != 1:
			_log("  [color=red]godot.js 缺少唯一的 Engine.prototype 补丁锚点[/color]")
			return ERR_FILE_CORRUPT
		content = content.replace(
			_prototype_copy_anchor,
			_prototype_copy_anchor + "\n" + _prototype_copy_patch,
		)
		modified = true
	var _prototype_ensure_patch := (
		"\t\tEngine.prototype['ensureFSDirectory'] = Engine.prototype.ensureFSDirectory;")
	if content.find(_prototype_ensure_patch) == -1:
		if content.count(_prototype_copy_anchor) != 1:
			_log("  [color=red]godot.js 缺少唯一的 Engine.prototype 目录补丁锚点[/color]")
			return ERR_FILE_CORRUPT
		content = content.replace(
			_prototype_copy_anchor,
			_prototype_copy_anchor + "\n" + _prototype_ensure_patch,
		)
		modified = true

	# TikTok's package scan forbids eval( tokens. Stub the eval function and
	# redirect its import while preserving the JavaScriptBridge object interface.
	if bool(PLATFORM_CONTRACTS[platform].forbids_javascript_eval):
		if content.contains("eval("):
			var eval_start := content.find("function _godot_js_eval(")
			var eval_tail := "break}return 0}"
			var eval_tail_start := content.find(eval_tail, eval_start)
			var bridge_start := content.find("var IDHandler", eval_start)
			# Godot 4.7+ minifies wasm import keys (e.g. "Ab:_godot_js_eval"),
			# so match the import entry by its value, not by its key.
			if _eval_import_regex == null:
				_eval_import_regex = RegEx.create_from_string(
					"(?<=[{,])[A-Za-z0-9_$]+:_godot_js_eval(?=[,}])")
			var eval_imports := _eval_import_regex.search_all(content)
			if (
				eval_start < 0
				or eval_tail_start <= eval_start
				or eval_tail_start >= bridge_start
				or eval_imports.size() != 1
			):
				_log("  [color=red]godot.js 的 JavaScript eval 实现不符合已认证结构[/color]")
				return ERR_FILE_CORRUPT
			var disabled_eval := (
				"function _godot_js_disabled(){GodotRuntime.error("
				+ "\"JavaScript eval is disabled for TikTok Mini Games\");return 0}"
			)
			var import_match: RegExMatch = eval_imports[0]
			var import_entry := import_match.get_string()
			var import_start := import_match.get_start()
			content = (
				content.substr(0, import_start)
				+ import_entry.trim_suffix("_godot_js_eval") + "_godot_js_disabled"
				+ content.substr(import_start + import_entry.length())
			)
			# Re-locate the body: the import rename may precede it.
			eval_start = content.find("function _godot_js_eval(")
			eval_tail_start = content.find(eval_tail, eval_start)
			content = (
				content.substr(0, eval_start)
				+ disabled_eval
				+ content.substr(eval_tail_start + eval_tail.length())
			)
			modified = true
		if content.contains("eval("):
			_log("  [color=red]TikTok godot.js 仍包含禁止的 eval()[/color]")
			return ERR_FILE_CORRUPT

	if modified:
		var utf8_bytes := content.to_utf8_buffer()
		var out := FileAccess.open(path, FileAccess.WRITE)
		if not out:
			return FileAccess.get_open_error()
		out.store_buffer(utf8_bytes)
		var write_error := out.get_error()
		out.close()
		if write_error != OK:
			return write_error
		if _file_size(path) != utf8_bytes.size():
			return ERR_FILE_CORRUPT
		if path.ends_with("js/libs/godot.js"):
			_staged_artifacts["js/libs/godot.js"] = {
				"size": utf8_bytes.size(),
				"sha256": _sha256_bytes(utf8_bytes),
			}
		_log("  已注入 mini-game 兼容补丁到 godot.js")
	return OK


# ─── Step 3: Copy common JS templates ─────────────────────────────

func _copy_common_templates(output_dir: String) -> Error:
	var common := TEMPLATES + "common/"
	for src_rel in COMMON_TEMPLATE_MAPPINGS:
		var dst_rel: String = str(COMMON_TEMPLATE_MAPPINGS[src_rel])
		var src_path: String = common + src_rel
		var dst_path: String = output_dir.path_join(dst_rel)
		var copy_result := _copy_file_with_sha256(src_path, dst_path)
		var err: Error = int(copy_result.get("error", ERR_CANT_CREATE))
		if err != OK:
			return err
		_staged_artifacts[dst_rel] = {
			"size": int(copy_result.size),
			"sha256": str(copy_result.sha256),
		}
	return OK


# ─── Step 4: Platform-specific templates ──────────────────────────

func _copy_platform_templates(
	platform: String,
	output_dir: String,
	appid: String,
	orientation: String,
) -> Error:
	if not SUPPORTED_PLATFORMS.has(platform):
		return ERR_INVALID_PARAMETER
	var plat_dir := TEMPLATES + platform + "/"
	var project_name := ProjectSettings.get_setting("application/config/name", "MiniGame")

	var game_copy := _copy_file_with_sha256(
		plat_dir + "game.js", output_dir.path_join("game.js"))
	var err: Error = int(game_copy.get("error", ERR_CANT_CREATE))
	if err != OK:
		return err
	_staged_artifacts["game.js"] = {
		"size": int(game_copy.size),
		"sha256": str(game_copy.sha256),
	}

	err = _copy_template(
		plat_dir + "game.json.template",
		output_dir.path_join("game.json"),
		appid, orientation, project_name,
		"game.json",
	)
	if err != OK:
		return err

	err = _copy_template(
		plat_dir + "project.config.json.template",
		output_dir.path_join("project.config.json"),
		appid, orientation, project_name,
		"project.config.json",
	)
	if err != OK:
		return err

	if bool(PLATFORM_CONTRACTS[platform].requires_private_config):
		err = _copy_template(
			plat_dir + "project.private.config.json.template",
			output_dir.path_join("project.private.config.json"),
			appid, orientation, project_name,
			"project.private.config.json",
		)
		if err != OK:
			return err
	return OK


# ─── File utilities ────────────────────────────────────────────────

static func _sha256_bytes(data: PackedByteArray) -> String:
	var hasher := HashingContext.new()
	hasher.start(HashingContext.HASH_SHA256)
	if not data.is_empty():
		hasher.update(data)
	return hasher.finish().hex_encode().to_lower()


func _copy_file_with_sha256(src: String, dst: String) -> Dictionary:
	var file := FileAccess.open(src, FileAccess.READ)
	if not file:
		_log("  [color=red]无法读取: %s[/color]" % src)
		return {"error": FileAccess.get_open_error()}
	var source_size := file.get_length()

	var dir := dst.get_base_dir()
	var err := DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(dir))
	if err != OK:
		file.close()
		return {"error": err}

	var out := FileAccess.open(dst, FileAccess.WRITE)
	if not out:
		var open_error := FileAccess.get_open_error()
		file.close()
		return {"error": open_error}
	var hasher := HashingContext.new()
	hasher.start(HashingContext.HASH_SHA256)
	var copied: int = 0
	while copied < source_size:
		var chunk_size := mini(1024 * 1024, source_size - copied)
		var chunk := file.get_buffer(chunk_size)
		if chunk.size() != chunk_size:
			file.close()
			out.close()
			return {"error": ERR_FILE_CORRUPT}
		hasher.update(chunk)
		out.store_buffer(chunk)
		if out.get_error() != OK:
			var chunk_error := out.get_error()
			file.close()
			out.close()
			return {"error": chunk_error}
		copied += chunk.size()
	file.close()
	out.flush()
	var write_error := out.get_error()
	out.close()
	if write_error != OK:
		return {"error": write_error}
	if _file_size(dst) != source_size:
		return {"error": ERR_FILE_CORRUPT}
	return {
		"error": OK,
		"size": source_size,
		"sha256": hasher.finish().hex_encode().to_lower(),
	}


func _copy_file(src: String, dst: String) -> Error:
	return int(_copy_file_with_sha256(src, dst).get("error", ERR_CANT_CREATE))


func _copy_template(
	src: String,
	dst: String,
	appid: String,
	orientation: String,
	project_name: String,
	staged_key: String = "",
) -> Error:
	var file := FileAccess.open(src, FileAccess.READ)
	if not file:
		_log("  [color=red]无法读取模板: %s[/color]" % src)
		return FileAccess.get_open_error()
	var text := file.get_as_text()
	file.close()

	text = text.replace("{{APPID}}", _json_string_contents(appid))
	text = text.replace("{{ORIENTATION}}", _json_string_contents(orientation))
	text = text.replace("{{NAME}}", _json_string_contents(project_name))

	if not staged_key.is_empty():
		return _write_text_recorded(dst.get_base_dir(), staged_key, text)
	return _write_text(dst, text)


func _write_text_recorded(base_dir: String, relative_path: String, text: String) -> Error:
	var path := base_dir.path_join(relative_path)
	var dir := path.get_base_dir()
	var err := DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(dir))
	if err != OK:
		return err
	var utf8 := text.to_utf8_buffer()
	var f := FileAccess.open(path, FileAccess.WRITE)
	if not f:
		return FileAccess.get_open_error()
	f.store_buffer(utf8)
	var write_error := f.get_error()
	f.close()
	if write_error != OK:
		return write_error
	if _file_size(path) != utf8.size():
		return ERR_FILE_CORRUPT
	_staged_artifacts[relative_path] = {
		"size": utf8.size(),
		"sha256": _sha256_bytes(utf8),
	}
	return OK


func _write_text(path: String, text: String) -> Error:
	var dir := path.get_base_dir()
	var err := DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(dir))
	if err != OK:
		return err
	var utf8 := text.to_utf8_buffer()
	var f := FileAccess.open(path, FileAccess.WRITE)
	if not f:
		return FileAccess.get_open_error()
	f.store_buffer(utf8)
	var write_error := f.get_error()
	f.close()
	if write_error != OK:
		return write_error
	return OK if _file_size(path) == utf8.size() else ERR_FILE_CORRUPT


func _generate_placeholder_images(output_dir: String) -> Error:
	var images_dir := output_dir.path_join("images")
	var err := DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(images_dir))
	if err != OK:
		return err

	var logo_dst := images_dir.path_join("logo.png")
	if not FileAccess.file_exists(logo_dst):
		var bundled := TEMPLATES + "common/images/logo.png"
		if FileAccess.file_exists(bundled):
			var logo_copy := _copy_file_with_sha256(bundled, logo_dst)
			err = int(logo_copy.get("error", ERR_CANT_CREATE))
			if err != OK:
				return err
			_staged_artifacts["images/logo.png"] = {
				"size": int(logo_copy.size),
				"sha256": str(logo_copy.sha256),
			}
			_log("  已复制 Godot 图标 → logo.png")
		else:
			var img := Image.create(128, 128, false, Image.FORMAT_RGBA8)
			img.fill(Color(0.278, 0.549, 0.749))
			err = img.save_png(ProjectSettings.globalize_path(logo_dst))
			if err != OK:
				return err
			_log("  生成占位 logo.png")

	var bg_dst := images_dir.path_join("background.png")
	if not FileAccess.file_exists(bg_dst):
		var img := Image.create(128, 128, false, Image.FORMAT_RGBA8)
		img.fill(Color(0.157, 0.173, 0.204))
		err = img.save_png(ProjectSettings.globalize_path(bg_dst))
		if err != OK:
			return err
		_log("  生成占位 background.png")
	return OK


func _write_buffer(path: String, data: PackedByteArray) -> Error:
	var dir := path.get_base_dir()
	var err := DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(dir))
	if err != OK:
		return err
	var f := FileAccess.open(path, FileAccess.WRITE)
	if not f:
		return FileAccess.get_open_error()
	f.store_buffer(data)
	var write_error := f.get_error()
	f.close()
	if write_error != OK:
		return write_error
	return OK if _file_size(path) == data.size() else ERR_FILE_CORRUPT


static func _json_string_contents(value: String) -> String:
	var encoded := JSON.stringify(value)
	return encoded.substr(1, encoded.length() - 2) if encoded.length() >= 2 else ""


func _log(msg: String) -> void:
	if log_callback.is_valid():
		log_callback.call(msg)
	else:
		print("[MiniGame] ", msg)
