# Supabase 配置

前端只使用公开的 publishable/anon key；真正的权限边界由 Auth 与 RLS 提供。

## Owner 登录

1. 关闭公开注册，只在 Authentication 后台创建自己的邮箱账号，并设置密码。
2. 在 SQL Editor 将该用户标记为 owner（替换邮箱）：

   ```sql
   update auth.users
   set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
     || '{"role":"owner"}'::jsonb
   where email = '你的邮箱';
   ```

3. 执行 [`2026-09-11-owner-auth.sql`](2026-09-11-owner-auth.sql) 更新 events RLS。
4. 执行 [`2026-09-11-career-panel.sql`](2026-09-11-career-panel.sql) 创建公开摘要表和 Owner 私有正文表。
5. 执行 [`2026-09-11-engineering.sql`](2026-09-11-engineering.sql) 创建 Career 原子保存与备份恢复 RPC。
6. 执行 [词汇盒子迁移](2026-11-19-vocabulary.sql) 创建 Owner 专用的追加记录表。
7. 执行 [词汇设备类型迁移](2026-11-19-vocabulary-device.sql) 增加设备类型。
8. 执行 [aki-log 迁移](2026-12-10-aki-log.sql) 创建私有事件表和类型登记表。
9. 重新登录，使新的 `app_metadata` 进入 JWT。

完成后在仓库根目录运行：

```bash
node scripts/check-remote.mjs
```

它会验证：公开注册已关闭、Career 两张表存在、匿名 events INSERT 已被 RLS 拒绝。写权限探针使用缺少必填字段的无效记录，不会留下数据。

## 备份与恢复

- Owner 页面点 **Export data** 下载原始 JSON，包含 events、公开面板状态和私有正文。
- 点 **Restore data** 选择该 JSON；恢复按 event id / panel 名合并，同 id 或同名 panel 会被备份内容覆盖，不会删除备份中不存在的数据。
- 恢复通过数据库 RPC 在单个事务内完成；格式不匹配或任一步失败时整体回滚。

页面使用邮箱 + 密码登录，不提供注册入口。Owner 登录后可在站内修改密码。

## 面板数据分层

- `panel_states`：公开摘要，匿名可读、仅 Owner 可写；不要存公司、薪资、联系人、具体经历或私人判断。
- `panel_private`：敏感正文与私有上下文，仅 Owner 可读写。
- `events`：只记录面板状态跨档等里程碑，不承担当前状态重建。

## aki-log

`aki_log_events` 是仅 Owner 可读取和追加的私人流水。`aki_log_event_types` 保存每版事件类型和表单条件。发布站点前先在目标 Supabase 应用迁移，并在测试环境验证 Owner 可追加和读取，匿名与登录但无 Owner 角色的请求均无法访问日志。

aki-log 页面提供独立的 CSV / JSONL 导出。数据库级备份应包含两张 aki-log 表。恢复数据库备份时先恢复类型版本，再按主键顺序恢复事件，保留原始 UUID 和时间。`auth/` 页面的站点备份仍使用版本 1 格式，aki-log 文件由其专用页面导出。
