use tauri::menu::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Runtime};

pub const MENU_ACTION_EVENT: &str = "menu-action";

pub fn action_for_menu_id(id: &str) -> Option<&'static str> {
    match id {
        "file:new" => Some("new"),
        "file:open" => Some("open"),
        "file:save" => Some("save"),
        "file:saveAs" => Some("saveAs"),
        "edit:find" => Some("find"),
        "edit:replace" => Some("replace"),
        "edit:undo" => Some("undo"),
        "edit:redo" => Some("redo"),
        "edit:bold" => Some("bold"),
        "edit:italic" => Some("italic"),
        "edit:strike" => Some("strike"),
        "view:source" => Some("toggleSource"),
        "view:outline" => Some("toggleOutline"),
        "view:theme" => Some("toggleTheme"),
        "view:openDemoFolder" => None,
        "help:about" => Some("about"),
        _ => None,
    }
}

pub fn install_native_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    let app_menu = {
        let app_about = PredefinedMenuItem::about(app, Some("关于 TIPO"), None)?;
        let app_hide = PredefinedMenuItem::hide(app, Some("隐藏 TIPO"))?;
        let app_hide_others = PredefinedMenuItem::hide_others(app, Some("隐藏其它"))?;
        let app_quit = PredefinedMenuItem::quit(app, Some("退出 TIPO"))?;
        let app_sep = PredefinedMenuItem::separator(app)?;

        Submenu::with_items(
            app,
            "TIPO",
            true,
            &[&app_about, &app_sep, &app_hide, &app_hide_others, &app_sep, &app_quit],
        )?
    };

    let file_new = MenuItem::with_id(app, "file:new", "新建", true, Some("CmdOrCtrl+N"))?;
    let file_open = MenuItem::with_id(app, "file:open", "打开…", true, Some("CmdOrCtrl+O"))?;
    let file_save = MenuItem::with_id(app, "file:save", "保存", true, Some("CmdOrCtrl+S"))?;
    let file_save_as = MenuItem::with_id(app, "file:saveAs", "另存为…", true, Some("CmdOrCtrl+Shift+S"))?;
    let file_sep1 = PredefinedMenuItem::separator(app)?;
    let file_sep2 = PredefinedMenuItem::separator(app)?;
    let file_close = MenuItem::with_id(app, "app:requestClose", "关闭窗口", true, None::<&str>)?;

    let file_menu = Submenu::with_items(
        app,
        "文件",
        true,
        &[&file_new, &file_open, &file_sep1, &file_save, &file_save_as, &file_sep2, &file_close],
    )?;

    let edit_undo = MenuItem::with_id(app, "edit:undo", "撤销", true, None::<&str>)?;
    let edit_redo = MenuItem::with_id(app, "edit:redo", "重做", true, None::<&str>)?;
    let edit_sep1 = PredefinedMenuItem::separator(app)?;
    let edit_cut = PredefinedMenuItem::cut(app, Some("剪切"))?;
    let edit_copy = PredefinedMenuItem::copy(app, Some("复制"))?;
    let edit_paste = PredefinedMenuItem::paste(app, Some("粘贴"))?;
    let edit_select_all = PredefinedMenuItem::select_all(app, Some("全选"))?;
    let edit_sep2 = PredefinedMenuItem::separator(app)?;
    let edit_bold = MenuItem::with_id(app, "edit:bold", "粗体", true, None::<&str>)?;
    let edit_italic = MenuItem::with_id(app, "edit:italic", "斜体", true, None::<&str>)?;
    let edit_strike = MenuItem::with_id(app, "edit:strike", "删除线", true, None::<&str>)?;
    let edit_sep3 = PredefinedMenuItem::separator(app)?;
    let edit_find = MenuItem::with_id(app, "edit:find", "查找…", true, Some("CmdOrCtrl+F"))?;
    #[cfg(target_os = "macos")]
    let replace_accel = Some("CmdOrCtrl+Alt+F");
    #[cfg(not(target_os = "macos"))]
    let replace_accel = Some("Ctrl+H");
    let edit_replace = MenuItem::with_id(app, "edit:replace", "查找并替换…", true, replace_accel)?;

    let edit_items: Vec<&dyn IsMenuItem<R>> = vec![
        &edit_undo,
        &edit_redo,
        &edit_sep1,
        &edit_cut,
        &edit_copy,
        &edit_paste,
        &edit_select_all,
        &edit_sep2,
        &edit_bold,
        &edit_italic,
        &edit_strike,
        &edit_sep3,
        &edit_find,
        &edit_replace,
    ];
    let edit_menu = Submenu::with_items(app, "编辑", true, &edit_items)?;

    let view_outline = MenuItem::with_id(app, "view:outline", "显示/隐藏大纲", true, Some("CmdOrCtrl+Shift+O"))?;
    let view_source = MenuItem::with_id(app, "view:source", "切换源码模式", true, Some("CmdOrCtrl+/"))?;
    let view_theme = MenuItem::with_id(app, "view:theme", "切换明暗主题", true, None::<&str>)?;
    let view_sep = PredefinedMenuItem::separator(app)?;
    let view_fullscreen = PredefinedMenuItem::fullscreen(app, Some("全屏"))?;

    let view_menu = Submenu::with_items(
        app,
        "视图",
        true,
        &[&view_outline, &view_source, &view_theme, &view_sep, &view_fullscreen],
    )?;

    let help_about = MenuItem::with_id(app, "help:about", "关于 TIPO", true, None::<&str>)?;
    let help_menu = Submenu::with_items(app, "帮助", true, &[&help_about])?;

    #[cfg(target_os = "macos")]
    let top_menus: Vec<&dyn IsMenuItem<R>> = vec![&app_menu, &file_menu, &edit_menu, &view_menu, &help_menu];
    #[cfg(not(target_os = "macos"))]
    let top_menus: Vec<&dyn IsMenuItem<R>> = vec![&file_menu, &edit_menu, &view_menu, &help_menu];

    let menu = Menu::with_items(app, &top_menus)?;
    app.set_menu(menu)?;
    Ok(())
}
