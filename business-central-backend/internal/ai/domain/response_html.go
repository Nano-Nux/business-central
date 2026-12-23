package domain

import (
	"bytes"
	"html"
	"strconv"
	"strings"

	nethtml "golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// AI responses are untrusted: the model can be steered by prompt injection in
// questions or stored records. Only a fixed formatting vocabulary survives.
// No URLs, images, styles, forms, embedded content, event handlers or
// arbitrary attributes are ever emitted, including for stored responses.
// The portal applies the same allowlist again before rendering
// (business-central-portal/lib/ai-html.ts); keep both in step.

const (
	maxResponseHTMLBytes = 64 * 1024
	maxResponseHTMLDepth = 32
	maxTableSpan         = 20
)

// ResponseHTMLTags is the formatting vocabulary the model may use.
var ResponseHTMLTags = map[string]bool{
	"p": true, "br": true, "hr": true, "div": true, "span": true,
	"strong": true, "b": true, "em": true, "i": true, "u": true, "s": true,
	"small": true, "mark": true, "sub": true, "sup": true, "code": true, "pre": true,
	"h2": true, "h3": true, "h4": true, "blockquote": true,
	"ul": true, "ol": true, "li": true, "dl": true, "dt": true, "dd": true,
	"table": true, "caption": true, "thead": true, "tbody": true, "tfoot": true,
	"tr": true, "th": true, "td": true,
}

// ResponseHTMLClasses are the presentation classes the portal styles.
var ResponseHTMLClasses = map[string]bool{
	"ai-stat-grid": true, "ai-stat-card": true, "stat-label": true, "stat-note": true,
	"ai-badge": true, "ai-positive": true, "ai-negative": true, "ai-warning": true,
	"ai-muted": true, "ai-note": true, "ai-restriction-box": true, "ai-error": true,
	"num": true,
}

var responseHTMLDropped = map[string]bool{
	"script": true, "style": true, "svg": true, "math": true, "iframe": true,
	"frame": true, "frameset": true, "object": true, "embed": true, "form": true,
	"template": true, "noscript": true, "textarea": true, "select": true,
	"title": true, "head": true, "link": true, "meta": true, "base": true,
	"xmp": true, "plaintext": true, "noembed": true, "noframes": true,
}

func SanitizeResponseHTML(raw string) string {
	if len(raw) > maxResponseHTMLBytes {
		return "<p>The response exceeded the allowed size. Please ask a more specific question.</p>"
	}
	context := &nethtml.Node{Type: nethtml.ElementNode, Data: "body", DataAtom: atom.Body}
	nodes, err := nethtml.ParseFragment(strings.NewReader(raw), context)
	if err != nil {
		return "<p>" + html.EscapeString(raw) + "</p>"
	}
	var out bytes.Buffer
	var render func(*nethtml.Node, int)
	render = func(n *nethtml.Node, depth int) {
		if n.Type == nethtml.TextNode {
			out.WriteString(html.EscapeString(n.Data))
			return
		}
		if n.Type != nethtml.ElementNode || n.Namespace != "" || responseHTMLDropped[n.Data] {
			return
		}
		keep := ResponseHTMLTags[n.Data] && depth < maxResponseHTMLDepth
		if keep {
			out.WriteString("<" + n.Data + responseHTMLAttributes(n) + ">")
		}
		for child := n.FirstChild; child != nil; child = child.NextSibling {
			render(child, depth+1)
		}
		if keep && n.Data != "br" && n.Data != "hr" {
			out.WriteString("</" + n.Data + ">")
		}
	}
	for _, n := range nodes {
		render(n, 0)
	}
	if strings.TrimSpace(out.String()) == "" {
		return "<p>No displayable response was returned.</p>"
	}
	return out.String()
}

func responseHTMLAttributes(n *nethtml.Node) string {
	var attrs strings.Builder
	for _, a := range n.Attr {
		if a.Namespace != "" {
			continue
		}
		switch a.Key {
		case "class":
			safe := []string{}
			for _, c := range strings.Fields(a.Val) {
				if ResponseHTMLClasses[c] {
					safe = append(safe, c)
				}
			}
			if len(safe) > 0 {
				attrs.WriteString(` class="` + strings.Join(safe, " ") + `"`)
			}
		case "colspan", "rowspan":
			if n.Data != "td" && n.Data != "th" {
				continue
			}
			if span, err := strconv.Atoi(strings.TrimSpace(a.Val)); err == nil && span >= 1 && span <= maxTableSpan {
				attrs.WriteString(" " + a.Key + `="` + strconv.Itoa(span) + `"`)
			}
		case "scope":
			if n.Data == "th" && (a.Val == "col" || a.Val == "row") {
				attrs.WriteString(` scope="` + a.Val + `"`)
			}
		}
	}
	return attrs.String()
}
