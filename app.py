"""Original Beautiful Soup / pasted comments app. Run: streamlit run app.py."""
from datetime import datetime, timezone

import streamlit as st

from sentiment import (
    DEFAULT_URL, LABELS, analyze_comments, clean_comments, fetch_comments,
    normalize_post_url, read_upload, results_csv,
)

st.set_page_config(page_title="Messi · Comment sentiment", page_icon="⚽", layout="wide")
st.caption("⚽ MESSI / INSTAGRAM COMMENTS")
st.title("What are the fans saying?")
st.write("Explore positive, negative, and neutral sentiment in comments on Messi’s Instagram post.")
st.info("English sentiment analysis: Spanish, other languages, sarcasm, and football slang may be misclassified. Scores are not confidence percentages.")
with st.sidebar:
    st.subheader("About the analysis")
    st.markdown("**Model:** VADER, for English social text.")
    st.markdown("**Positive:** score ≥ 0.05\n\n**Negative:** score ≤ −0.05\n\n**Neutral:** between −0.05 and 0.05")
    st.caption("This legacy app supports up to 5,000 comments and 2 MB files. For Chrome extension exports and larger collections, run analyze_export.py.")

source = st.radio("Comment source", ["Instagram URL", "Paste comments", "Upload TXT or CSV"], horizontal=True)
with st.form("comments_form"):
    if source == "Instagram URL":
        url = st.text_input("Instagram post URL", value=DEFAULT_URL)
        st.caption("Beautiful Soup reads static HTML. Instagram often omits comments or requires login. The Chrome extension is the recommended collector.")
    elif source == "Paste comments":
        pasted = st.text_area("Comments — one per line", height=200, max_chars=2_000_000)
    else:
        upload = st.file_uploader("Comments file", type=["txt", "csv"])
        st.caption("UTF-8 TXT: one comment per line. CSV: comment, comments, or text column. Maximum 2 MB.")
    submitted = st.form_submit_button("Analyze comments", type="primary")

if submitted:
    st.session_state.pop("analysis", None)
    try:
        with st.spinner("Reading and analyzing comments…"):
            if source == "Instagram URL":
                comments = fetch_comments(url)
                provenance = normalize_post_url(url)
            elif source == "Paste comments":
                comments = clean_comments(pasted.splitlines())
                provenance = "Pasted comments; association with the post is supplied by you."
            else:
                if upload is None:
                    raise ValueError("Choose a TXT or CSV file first.")
                comments = read_upload(upload.getvalue(), upload.name)
                provenance = f"Uploaded file: {upload.name}"
            st.session_state.analysis = {
                "rows": analyze_comments(comments), "source": provenance,
                "time": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
            }
    except ValueError as exc:
        st.error(str(exc))

if "analysis" in st.session_state:
    result = st.session_state.analysis
    rows = result["rows"]
    st.divider()
    st.subheader("Sentiment breakdown")
    st.write(f"Source: {result['source']}")
    st.caption(f"Analyzed {result['time']} · Results describe the supplied sample, not all comments on the post.")
    counts = {label: sum(row["Sentiment"] == label for row in rows) for label in LABELS}
    columns = st.columns(4)
    columns[0].metric("Comments analyzed", f"{len(rows):,}")
    for column, (label, count) in zip(columns[1:], counts.items()):
        column.metric(label, f"{count:,}")
        column.caption(f"{count / len(rows):.1%} of the sample")
    st.bar_chart([{"Sentiment": label, "Comments": count} for label, count in counts.items()], x="Sentiment", y="Comments", color="Sentiment")
    selected = st.multiselect("Show sentiments", list(LABELS), default=list(LABELS))
    st.dataframe([row for row in rows if row["Sentiment"] in selected], hide_index=True)
    st.download_button("Download all results as CSV", results_csv(rows), "messi_comment_sentiment.csv", "text/csv")
else:
    st.caption("Results appear after you supply comments and select Analyze comments.")
