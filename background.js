// A full tab is used because a small popup can close while you pick files.
chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: "app.html" }));
