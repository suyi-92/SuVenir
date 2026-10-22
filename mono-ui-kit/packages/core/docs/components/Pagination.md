# Pagination

独立的受控分页导航。复用 Button、SelectField 和共享主题；不依赖 DataTable，视觉仍待用户检查。

## 当前需求
提供上一页、下一页、页码、记录范围与可选的每页数量。core 只显示状态并发出交互请求，不取数、切割业务记录、保存状态或清空勾选。

## 接口

从 `@mono-ui/core` 导入 `Pagination` 和 `PaginationProps`，同时加载 `@mono-ui/core/styles.css`。

| 参数 | 说明 |
| --- | --- |
| `page: number` | 从 1 开始的受控当前页。 |
| `pageSize: number` | 受控每页数量。 |
| `totalItems: number` | 当前筛选结果总数。 |
| `onPageChange(page: number): void` | 用户请求相邻有效页时调用。 |
| `pageSizeOptions?: readonly number[]` | 可选的每页数量；与回调同时提供才显示 SelectField。 |
| `onPageSizeChange?(pageSize: number): void` | 请求每页数量变化，不同时调用 `onPageChange`。 |
| `label?: string` | navigation 的可访问名称，默认“分页”；同页多个分页时应区分名称。 |

父组件未接受回调时，页码与数量保持原 props 的显示，不乐观更新。挂载、props 改变或归一化不会产生纠正回调；只在用户请求不同有效页/数量时回调，避免回调循环。修改每页数量是否回到第一页、换页是否清空勾选，由调用方决定。

有限 `totalItems` 向下取整并限制到 `[0, Number.MAX_SAFE_INTEGER]`，非有限值按 0 处理。有限且至少为 1 的 `pageSize` 向下取整并限制到 `Number.MAX_SAFE_INTEGER`，其余回退 10。有限 `page` 向下取整，并限制到 `[1, max(1, 总页数)]`，非有限值按 1 显示。这些处理只保证导航显示/请求有效，不改写调用方状态。

数量选项只保留正的安全整数，按原顺序去重，并在缺失时追加归一化后的当前数量；不修改输入数组。两个可选参数缺少任意一个时不显示选择器。显式传入空数组时，只有当前数量选项。

有记录时显示“第 1–10 条，共 23 条”和“第 1 / 3 页”；零条显示“共 0 条”和“暂无数据”，两个翻页按钮均禁用。第一页禁用上一页、最后一页禁用下一页；单页时两者都禁用。末页范围不超过总数。

## 组合示例

```tsx
import {useState} from 'react';
import {Pagination} from '@mono-ui/core';

const [page, setPage] = useState(1);
const [pageSize, setPageSize] = useState(10);
// 业务层先筛选，再对完整筛选结果排序，最后分页。
const pages = Math.max(1, Math.ceil(sortedRows.length / pageSize));
const currentPage = Math.min(page, pages);
const rows = sortedRows.slice((currentPage - 1) * pageSize, currentPage * pageSize);

<Pagination page={currentPage} pageSize={pageSize} totalItems={sortedRows.length}
  onPageChange={next => {setPage(next); setCheckedKeys([]);}}
  pageSizeOptions={[5, 10, 20]}
  onPageSizeChange={next => {setPageSize(next); setPage(1); setCheckedKeys([]);}} />
```

示例中的分页/清空选择是业务策略。删除导致页数缩减时，业务层还应收敛自己持有的页码；不能只依靠组件的防御显示。详情查询应使用完整记录集中的 ID。

## 可访问性与布局

使用有名称的原生 `nav`，范围与页码组合为 polite、atomic 状态。翻页使用公共原生 Button，支持 Tab、Enter/Space、禁用与焦点样式，放在表单内不提交。每页数量使用名称为“每页数量”的 SelectField，显示“10 条 / 页”；键盘和菜单焦点规则沿用 SelectField。组件不更改 DataTable 的原生 table 语义。

摘要与控件允许按容器宽度换行，保持深浅主题和公共控件规格；不通过页面覆盖按钮或选择器皮肤。

## 验证

组件实验室的数据展示分组和真实项目列表使用同一组件。`tests/e2e/pagination-contract.spec.ts` 覆盖父组件拒绝/外部更新、零条/单页/多页/末页、异常数字/选项、无隐式重置、键盘、状态语义、表单与窄容器深浅主题。业务数据顺序、选择、删除及菜单回焦由项目列表回归覆盖；真实固定包消费另有最小分页用例。实际执行结果见工程 `docs/VALIDATION.md`。
