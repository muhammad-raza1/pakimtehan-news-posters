"""Outlets that supply their own photo (own_images in sources.yaml): helpers in fetch_news.py."""
import feedparser

from fetch_news import _entry_image, full_size


def test_full_size_strips_thumbnail_suffix():
    assert full_size("https://img.express.pk/media/images/a/a-600x450.webp") == "https://img.express.pk/media/images/a/a.webp"
    assert full_size("https://x.com/p/photo.jpg") == "https://x.com/p/photo.jpg"
    assert full_size("") == ""


def test_entry_image_reads_media_content_then_img_tag():
    xml = ('<rss xmlns:media="http://search.yahoo.com/mrss/" version="2.0"><channel><item><title>t</title>'
           '<media:content url="https://a.tv/x.jpg" medium="image"/></item>'
           '<item><title>u</title><description>&lt;img src="https://a.tv/y.png"&gt; text</description></item>'
           '<item><title>v</title></item></channel></rss>')
    e = feedparser.parse(xml).entries
    assert _entry_image(e[0]) == "https://a.tv/x.jpg"
    assert _entry_image(e[1]) == "https://a.tv/y.png"
    assert _entry_image(e[2]) == ""
