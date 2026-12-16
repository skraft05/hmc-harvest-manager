import { bindRoute } from '../../server.mjs'

const route = bindRoute('/api/owner/overview')

export default route
export { route as GET }
