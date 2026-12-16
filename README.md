# MeetingCopilot

[简体中文](README.zh-CN.md)

## New features

| Feature | What it does |
| --- | --- |
| Streaming answers | Text answers appear as the model generates them. Screenshots go to a separate vision model without switching modes. |
| Automatic follow-ups | Auto groups questions with nearby conditions. It responds quickly to short follow-ups such as “Why?” and waits longer for multipart questions. |
| Answer length and Bailian thinking | Choose Quick, Standard or Deep. Standard and Deep show a conclusion and keywords with expandable details when the model follows the requested format. |
| Roles and project facts | Tailor answers to testing, embedded systems or general roles. The app recognizes project questions, troubleshooting, test scenarios and technical trade-offs. |
| Speaker context and terminology | The app distinguishes your microphone transcript from the other speaker and AI suggestions. Correct terms with a glossary or edit individual lines. |
| Audio checks and timing | Check both audio channels for silence or interruptions. Inspect recognition, question grouping, document retrieval and model response times. |
| Windows region capture and window movement | With capture protection active, select two opposite corners to take a screenshot. The window moves when you release the title bar. |

## How to use

### 1. Start the updated app

These features are on [`feature/interview-p0-20261215`](https://github.com/Halley7025/meetingcopilot/tree/feature/interview-p0-20261215). If you already have this build, open it and look for **Interview** in the title bar. To run from source, install Node.js 20 or later and npm, then run the following commands.

```bash
git clone --branch feature/interview-p0-20261215 --single-branch https://github.com/Halley7025/meetingcopilot.git
cd meetingcopilot
npm ci
npm run dev
```

Use the setup wizard to configure speech recognition and a text model. For screenshot questions, enter the vision endpoint, model name and API key in Settings.

### 2. Set up a session

1. Import your **Resume** and **JD** in the right pane. Open **Interview** and select a role, or use automatic detection based on the job description and glossary.
2. Select **Add project** and enter your responsibilities, tools, problem, actions and outcome. Record any limits under **Outside my scope or uncertain**, then select **Confirm facts and save**.
3. To include local documents, enable local knowledge in Settings and choose a folder. Once indexing finishes, open **Library**, enable **Use knowledge in this session**, select documents and click **Apply scope**. Auto searches while it waits for the question to finish.

Transcript questions may send your resume, job description, recent microphone excerpts, facts from up to two projects and relevant document excerpts to the configured text provider. Include only material you can share.

### 3. Check audio and correct transcripts

1. Stop both channels and open **Audio check**. Choose **Other party** and play audio, or choose **Microphone** and speak during **Test 10 s**. The check measures levels locally without saving or transcribing audio.
2. Click **Start** to capture the other party and turn on **Auto** for new questions. Enable your microphone separately to include your own speech. Click **⚡Ans** beside a missed question.
3. Open **Terms** and enter one correction per line, such as `py test=Pytest`. Rules apply to future transcripts. For an existing line, select **Edit**, correct the text and choose **Save and answer**.

### 4. Adjust answers and inspect delays

- Select **Quick** at the bottom right for one or two sentences. **Standard** shortens brief follow-ups automatically. Choose **Deep** for a fuller explanation.
- On supported Bailian models, **Interview → Bailian thinking → Auto** enables thinking only for Deep transcript answers. If a model rejects the extra parameters, select **Provider default** and retry manually.
- Expand **First text** or **Total** above an answer. First text starts when the model request is sent. Auto totals include available recognition and merge times, counting overlapping retrieval only once. Screenshots show the full vision response time.

### 5. Capture a region or move the window on Windows

Check that **Current protection** shows **On**. After changing the preference, quit from the system tray and reopen the app.

- **Capture a region** by placing the pointer at one corner and pressing `Ctrl+Shift+S`, then pressing it again at the opposite corner on the same display. The second press captures and sends the crop. You can type a question first or use your customized shortcut.
- **Cancel** with **Cancel screenshot** or wait 15 seconds. To select by dragging on the primary display, hold `Shift` and click the camera.
- **Move the window** by dragging the app name or empty title bar and releasing the mouse. Test with your sharing software first, as it may still capture the pointer or window.
