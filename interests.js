// 요즘 나의 관심사 4가지 (소개 페이지 카드와 관심사 페이지가 함께 사용)
// 이름이나 소개 글을 바꾸려면 여기만 고치면 돼요. id(ai, golf, travel, think)는 저장된 글과 연결돼 있어서 바꾸면 안 돼요.
window.INTERESTS = [
  { id: "ai", name: "AI와 새로운 기술", desc: "AI에게 묻고 직접 만들어 보며 배우는 중", color: "#5B7FD6",
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/></svg>' },
  { id: "golf", name: "골프와 일상", desc: "주말 라운딩과 소소한 하루 이야기", color: "#3FA285",
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 18V3l6 3-6 3"/><path d="M8.5 15.5C5.8 16 4 17 4 18.2 4 19.8 7.6 21 12 21s8-1.2 8-2.8c0-1.2-1.8-2.2-4.5-2.7"/></svg>' },
  { id: "travel", name: "여행과 경험", desc: "다녀온 곳, 해본 일, 새로 알게 된 것", color: "#E0A030",
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 19.5h19"/><path d="M4.2 13.6 3 9.5l2-.6 2.2 2.4 4.2-1.4L8 4.5l2.4-.8 6 5.4 3.6-1.2a1.6 1.6 0 0 1 1 3l-15 5.1z"/></svg>' },
  { id: "think", name: "생각과 기록", desc: "인생 2막을 준비하며 드는 생각들", color: "#8A6BC7",
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h11a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M4 17a2 2 0 0 1 2-2h12M8 7h6M8 10.5h4"/></svg>' }
];
