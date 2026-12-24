#!/bin/bash
# usage: launch.sh  -> fresh vault + Obsidian on :9333
if [ -f /tmp/e2e/pid ]; then kill -- -$(cat /tmp/e2e/pid) 2>/dev/null; sleep 1; fi
export HOME=/tmp/e2e/home; rm -rf $HOME /tmp/e2e/vault; mkdir -p $HOME/.config/obsidian /tmp/e2e/vault/.obsidian/plugins/hakoniwa
V=/tmp/e2e/vault; P=$V/.obsidian/plugins/hakoniwa
cp /home/claude/hakoniwa/{main.js,manifest.json,styles.css} $P/
echo '["hakoniwa"]' > $V/.obsidian/community-plugins.json
echo "{\"vaults\":{\"t1\":{\"path\":\"$V\",\"ts\":1766500000000,\"open\":true}},\"updateDisabled\":true}" > $HOME/.config/obsidian/obsidian.json
echo "{\"x\":0,\"y\":0,\"width\":${W:-820},\"height\":${H:-1180},\"isMaximized\":false,\"devTools\":false,\"zoom\":0}" > $HOME/.config/obsidian/t1.json
cd /tmp/obs/obsidian-1.16.2
setsid xvfb-run -a -s "-screen 0 1280x1400x24" ./obsidian --no-sandbox --disable-gpu --remote-debugging-port=9333 --touch-events=enabled > /tmp/e2e/log.txt 2>&1 &
echo $! > /tmp/e2e/pid
for i in $(seq 40); do curl -s localhost:9333/json/version >/dev/null && break; sleep 0.5; done
