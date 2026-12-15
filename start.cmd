@echo off
setlocal
pushd "%~dp0" || exit /b 1
call npm.cmd start
set "result=%errorlevel%"
popd
exit /b %result%
