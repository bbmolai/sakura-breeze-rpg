@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ==================================================
echo   樱风海滨物语 - 一键上传到 GitHub 并开启在线试玩
echo ==================================================
echo.

where gh >nul 2>nul
if errorlevel 1 (
    echo [错误] 未检测到 GitHub CLI (gh)，请先安装 GitHub CLI。
    pause
    exit /b 1
)

echo [1/4] 检查 GitHub 登录状态...
gh auth status >nul 2>nul
if errorlevel 1 (
    echo 尚未登录 GitHub，即将打开浏览器进行设备码授权...
    echo （请在浏览器中粘贴终端显示的 8 位验证码并点击确认）
    echo.
    gh auth login --hostname github.com --git-protocol https --web
    if errorlevel 1 (
        echo [错误] GitHub 授权未完成，请重试。
        pause
        exit /b 1
    )
)
echo 已登录 GitHub！
echo.

echo [2/4] 确认本地 Git 提交状态...
git status -s
echo.

echo [3/4] 创建公开仓库 sakura-breeze-rpg 并推送代码...
gh repo create sakura-breeze-rpg --public --source=. --remote=origin --push --description "樱风海滨物语 - Three.js 二次元 3D 开放世界网页游戏"
if errorlevel 1 (
    echo 仓库可能已存在，尝试直接推送到 origin main...
    git push -u origin main
)
echo.

echo [4/4] 尝试自动开启 GitHub Pages（使用 main 分支根目录）...
for /f "delims=" %%u in ('gh api user --jq ".login"') do set GH_USER=%%u
gh api --method POST "repos/%GH_USER%/sakura-breeze-rpg/pages" -f "source[branch]=main" -f "source[path]=/" >nul 2>nul
for /f "delims=" %%r in ('gh repo view --json url --jq ".url"') do set REPO_URL=%%r

echo.
echo ==================================================
echo   上传完成！
echo   仓库地址：%REPO_URL%
echo   在线试玩地址可在仓库 Settings - Pages 页面查看
echo   （GitHub Pages 首次构建通常需要 1~2 分钟生效）
echo ==================================================
echo.
pause
