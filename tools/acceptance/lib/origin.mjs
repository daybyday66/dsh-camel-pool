// worker 的首个依赖。与后续观察器启用及插件导入的时刻分开保存。
export const firstObservableMs = performance.now();
